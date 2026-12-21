import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await app.request(path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Compute Network HTTP: node registration, heartbeat, lease lifecycle, expiry recovery and status gates', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Compute HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const node = await req(app, '/api/v1/compute/nodes', { method: 'POST', body: { name: 'MacBook Compute Node', os: 'macOS', arch: 'arm64', cpuCores: 12, memoryGb: 32, gpu: 'Apple Silicon', localRuntimes: ['ollama'], installedModels: ['qwen3-coder:30b'], supportedTools: ['tests'], supportedClassifications: ['project_internal'], maxConcurrentLeases: 1 } });
    assert.equal(node.status, 201, JSON.stringify(node.body)); const nid = node.body.id; let token = node.body.workerToken; const wh = () => ({ 'x-compute-worker-token': token });
    assert.ok(token, 'registration returns the worker token once');
    assert.equal((await req(app, '/api/v1/compute/nodes')).body.nodes.length, 1); assert.equal((await req(app, '/api/v1/compute/nodes')).body.nodes[0].workerAuthConfigured, true);
    assert.equal((await req(app, `/api/v1/compute/nodes/${nid}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' } })).status, 401);
    assert.equal((await req(app, `/api/v1/compute/nodes/${nid}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': 'wrong' } })).status, 401);
    const rotated = await req(app, `/api/v1/compute/nodes/${nid}/token`, { method: 'POST', body: {} }); assert.equal(rotated.status, 200); assert.ok(rotated.body.workerToken); assert.notEqual(rotated.body.workerToken, token); const oldToken = token; token = rotated.body.workerToken;
    assert.equal((await req(app, `/api/v1/compute/nodes/${nid}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': oldToken } })).status, 401);
    const beat = await req(app, `/api/v1/compute/nodes/${nid}/heartbeat`, { method: 'POST', body: { networkHealth: 'online', availableStorageGb: 100 }, headers: wh() });
    assert.equal(beat.status, 200); assert.equal(beat.body.networkHealth, 'online');
    assert.equal((await req(app, '/api/v1/compute/leases', { method: 'POST', body: { nodeId: nid, projectId: project.id, workerId: 'worker-1', taskRef: 'no-token', classification: 'project_internal', ttlSeconds: 60 } })).status, 401);
    const lease = await req(app, '/api/v1/compute/leases', { method: 'POST', body: { nodeId: nid, projectId: project.id, workerId: 'worker-1', taskRef: 'synthetic-task', classification: 'project_internal', ttlSeconds: 60 }, headers: wh() });
    assert.equal(lease.status, 201, JSON.stringify(lease.body)); assert.equal(lease.body.status, 'active');
    assert.equal((await req(app, '/api/v1/compute/leases', { method: 'POST', body: { nodeId: nid, projectId: project.id, workerId: 'worker-2', taskRef: 'over-capacity', classification: 'project_internal' }, headers: wh() })).status, 400);
    assert.equal((await req(app, `/api/v1/compute/leases/${lease.body.id}/heartbeat`, { method: 'POST', body: { workerId: 'worker-1', ttlSeconds: 120 } })).status, 401);
    assert.equal((await req(app, `/api/v1/compute/leases/${lease.body.id}/heartbeat`, { method: 'POST', body: { workerId: 'worker-1', ttlSeconds: 120 }, headers: wh() })).status, 200);
    assert.equal((await req(app, `/api/v1/compute/leases/${lease.body.id}/release`, { method: 'POST', body: { workerId: 'worker-1', status: 'completed' } })).status, 401);
    assert.equal((await req(app, `/api/v1/compute/leases/${lease.body.id}/release`, { method: 'POST', body: { workerId: 'worker-1', status: 'completed' }, headers: wh() })).body.status, 'completed');
    assert.equal((await req(app, `/api/v1/compute/leases?projectId=${other.id}`)).body.leases.length, 0);
    assert.equal((await req(app, '/api/v1/compute/leases', { method: 'POST', body: { nodeId: nid, projectId: project.id, workerId: 'worker-3', taskRef: 'expire-me', classification: 'project_internal', ttlSeconds: 60 }, headers: wh() })).status, 201);
    db.prepare("UPDATE compute_leases SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE worker_id = 'worker-3'").run();
    const rec = await req(app, '/api/v1/compute/leases/recover-expired', { method: 'POST' });
    assert.equal(rec.status, 200); assert.equal(rec.body.recovered >= 1, true);
    assert.equal((await req(app, `/api/v1/compute/nodes/${nid}/status`, { method: 'POST', body: { status: 'paused' } })).body.status, 'paused');
    assert.equal((await req(app, '/api/v1/compute/leases', { method: 'POST', body: { nodeId: nid, projectId: project.id, workerId: 'worker-4', taskRef: 'paused-lease', classification: 'project_internal' }, headers: wh() })).status, 400);
    assert.equal((await req(app, `/api/v1/compute/nodes/${nid}/status`, { method: 'POST', body: { status: 'revoked' } })).body.status, 'revoked');
    assert.equal((await req(app, `/api/v1/compute/nodes/${nid}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: wh() })).status, 400);
    const summary = await req(app, '/api/v1/compute/summary');
    assert.equal(summary.status, 200); assert.equal(summary.body.nodes, 1); assert.match(summary.body.note, /separate from remote-control devices/);
  } finally { runtime.db.close(); }
});

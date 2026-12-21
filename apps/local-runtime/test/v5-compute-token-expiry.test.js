import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
async function req(app, path, { method = 'GET', body, headers = {} } = {}) { const res = await app.request(path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, body: data }; }
const nodeBody = { name: 'Token expiry node', os: 'macOS', arch: 'arm64', cpuCores: 8, memoryGb: 16, localRuntimes: [], installedModels: [], supportedTools: ['tests'], supportedClassifications: ['project_internal'], maxConcurrentLeases: 1 };
test('V5 compute worker token max-age: old token is refused and rotation restores access with a new token', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, computeWorkerTokenMaxAgeMs: 1000 }); const { app, db } = runtime; try {
    assert.equal((await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Token expiry project' } })).status, 201);
    const node = await req(app, '/api/v1/compute/nodes', { method: 'POST', body: nodeBody }); assert.equal(node.status, 201, JSON.stringify(node.body)); const oldToken = node.body.workerToken;
    assert.equal((await req(app, `/api/v1/compute/nodes/${node.body.id}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': oldToken } })).status, 200);
    db.prepare("UPDATE compute_nodes SET worker_token_issued_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(node.body.id);
    assert.equal((await req(app, `/api/v1/compute/nodes/${node.body.id}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': oldToken } })).status, 401);
    const rotated = await req(app, `/api/v1/compute/nodes/${node.body.id}/token`, { method: 'POST', body: {} }); assert.equal(rotated.status, 200); assert.ok(rotated.body.workerToken); assert.notEqual(rotated.body.workerToken, oldToken);
    assert.equal((await req(app, `/api/v1/compute/nodes/${node.body.id}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': oldToken } })).status, 401);
    assert.equal((await req(app, `/api/v1/compute/nodes/${node.body.id}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': rotated.body.workerToken } })).status, 200);
  } finally { db.close(); }
});
test('V5 compute worker token expiry remains opt-in when max age is null', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); const { app, db } = runtime; try {
    await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'No expiry project' } });
    const node = await req(app, '/api/v1/compute/nodes', { method: 'POST', body: { ...nodeBody, name: 'No expiry node' } }); const token = node.body.workerToken;
    db.prepare("UPDATE compute_nodes SET worker_token_issued_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(node.body.id);
    assert.equal((await req(app, `/api/v1/compute/nodes/${node.body.id}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: { 'x-compute-worker-token': token } })).status, 200);
  } finally { db.close(); }
});

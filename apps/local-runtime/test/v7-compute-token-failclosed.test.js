// P0-COMPUTE-TOKEN: HTTP-level fail-closed worker token checks. A legacy node
// with a null/empty/malformed worker_token_hash can no longer heartbeat or
// touch a lease; owner rotation (with delivered issued/expires metadata)
// restores access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function req(app, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await app.request(path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

const nodeBody = {
  name: 'Fail-closed compute node', os: 'macOS', arch: 'arm64', cpuCores: 8, memoryGb: 16,
  localRuntimes: [], installedModels: [], supportedTools: ['tests'],
  supportedClassifications: ['project_internal'], maxConcurrentLeases: 1,
};

test('V5 compute token fail-closed over HTTP: null/empty/malformed hash refuses heartbeat, acquire, renew, release and claim; rotation restores', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  const { app, db } = runtime;
  try {
    const projectRes = await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Fail-closed project' } });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const node = await req(app, '/api/v1/compute/nodes', { method: 'POST', body: nodeBody });
    assert.equal(node.status, 201, JSON.stringify(node.body));
    const nid = node.body.id; const token = node.body.workerToken;
    assert.ok(token); assert.ok(Number.isFinite(Date.parse(node.body.workerTokenIssuedAt))); assert.ok(Number.isFinite(Date.parse(node.body.workerTokenExpiresAt)));
    const wh = (t = token) => ({ 'x-compute-worker-token': t });
    const beat = (t = token) => req(app, `/api/v1/compute/nodes/${nid}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: wh(t) });

    assert.equal((await beat()).status, 200);
    const lease = await req(app, '/api/v1/compute/leases', {
      method: 'POST',
      body: { nodeId: nid, projectId, workerId: 'worker-1', taskRef: 'task-failclosed', classification: 'project_internal', ttlSeconds: 300 },
      headers: wh(),
    });
    assert.equal(lease.status, 201, JSON.stringify(lease.body)); const leaseId = lease.body.id;

    const broken = async (label) => {
      assert.equal((await beat()).status, 401, `${label}: heartbeat refused`);
      assert.equal((await req(app, '/api/v1/compute/leases', {
        method: 'POST',
        body: { nodeId: nid, projectId, workerId: 'worker-2', taskRef: 'task-new', classification: 'project_internal', ttlSeconds: 300 },
        headers: wh(),
      })).status, 401, `${label}: acquire refused`);
      assert.equal((await req(app, `/api/v1/compute/leases/${leaseId}/heartbeat`, {
        method: 'POST', body: { workerId: 'worker-1', ttlSeconds: 120 }, headers: wh(),
      })).status, 401, `${label}: renew refused`);
      assert.equal((await req(app, `/api/v1/compute/leases/${leaseId}/release`, {
        method: 'POST', body: { workerId: 'worker-1', status: 'completed' }, headers: wh(),
      })).status, 401, `${label}: release refused`);
      assert.equal((await req(app, `/api/v1/compute/leases/${leaseId}/claim`, {
        method: 'POST', body: { workerId: 'worker-1' }, headers: wh(),
      })).status, 401, `${label}: claim refused`);
      const leases = await req(app, `/api/v1/compute/leases?nodeId=${nid}`);
      assert.equal(leases.body.leases.find((l) => l.id === leaseId).status, 'active', `${label}: refused calls changed no lease state`);
    };

    db.prepare('UPDATE compute_nodes SET worker_token_hash = NULL WHERE id = ?').run(nid);
    await broken('null hash');
    db.prepare("UPDATE compute_nodes SET worker_token_hash = '' WHERE id = ?").run(nid);
    await broken('empty hash');
    db.prepare("UPDATE compute_nodes SET worker_token_hash = 'ab' WHERE id = ?").run(nid);
    await broken('malformed hash');

    // The owner rotation endpoint issues a fresh bounded token and metadata.
    const rotated = await req(app, `/api/v1/compute/nodes/${nid}/token`, { method: 'POST', body: {} });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    assert.ok(rotated.body.workerToken); assert.notEqual(rotated.body.workerToken, token);
    assert.ok(Number.isFinite(Date.parse(rotated.body.workerTokenExpiresAt)));
    assert.ok(rotated.body.workerTokenMaxAgeMs > 0 && rotated.body.workerTokenMaxAgeMs <= 365 * 24 * 60 * 60 * 1000);
    assert.equal((await beat(token)).status, 401, 'old token remains refused after rotation');
    assert.equal((await beat(rotated.body.workerToken)).status, 200, 'rotation restores heartbeat access');
    assert.equal((await req(app, `/api/v1/compute/leases/${leaseId}/heartbeat`, {
      method: 'POST', body: { workerId: 'worker-1', ttlSeconds: 120 }, headers: wh(rotated.body.workerToken),
    })).status, 200, 'rotation restores lease renewal');
    assert.equal((await req(app, `/api/v1/compute/leases/${leaseId}/release`, {
      method: 'POST', body: { workerId: 'worker-1', status: 'completed' }, headers: wh(rotated.body.workerToken),
    })).status, 200, 'rotation restores lease release');
  } finally { db.close(); }
});

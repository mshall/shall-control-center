import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Managed Preview HTTP: bounded session, takeover, instructions, handover, pause and end', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Preview HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/previews', { method: 'POST', body: { projectId: project.id, title: 'Synthetic browser preview', previewKind: 'browser', environment: 'synthetic-test', authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate','read'], dataClassification: 'project_confidential', agentName: 'agent-a' } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const sid = created.body.id;
    assert.equal(created.body.status, 'active'); assert.equal(created.body.controlOwner, 'agent'); assert.equal(created.body.labels.streamingImplemented, false);
    assert.equal((await req(app, `/api/v1/previews?projectId=${other.id}`)).body.sessions.length, 0);
    assert.equal((await req(app, `/api/v1/previews/${sid}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, '/api/v1/previews', { method: 'POST', body: { projectId: project.id, title: 'No domains', previewKind: 'browser', environment: 'synthetic', authorizedDomains: [] } })).status, 400);
    const taken = await req(app, `/api/v1/previews/${sid}/takeover`, { method: 'POST', body: {} });
    assert.equal(taken.status, 200); assert.equal(taken.body.status, 'owner_control'); assert.equal(taken.body.controlOwner, 'owner');
    const instructed = await req(app, `/api/v1/previews/${sid}/instructions`, { method: 'POST', body: { instruction: 'Complete the manual test action, then hand back.' } });
    assert.equal(instructed.status, 200); assert.equal(instructed.body.currentOperation, 'Complete the manual test action, then hand back.');
    assert.equal((await req(app, `/api/v1/previews/${sid}/return-control`, { method: 'POST', body: {} })).body.controlOwner, 'agent');
    assert.equal((await req(app, `/api/v1/previews/${sid}/pause`, { method: 'POST', body: {} })).body.status, 'paused');
    assert.equal((await req(app, `/api/v1/previews/${sid}/takeover`, { method: 'POST', body: {} })).status, 400);
    assert.equal((await req(app, `/api/v1/previews/${sid}/resume`, { method: 'POST', body: {} })).body.status, 'active');
    const ended = await req(app, `/api/v1/previews/${sid}/end`, { method: 'POST', body: { reason: 'Synthetic session complete' } });
    assert.equal(ended.status, 200); assert.equal(ended.body.status, 'ended'); assert.ok(ended.body.endedAt);
    assert.equal((await req(app, `/api/v1/previews/${sid}/pause`, { method: 'POST', body: {} })).status, 400);
    const events = ended.body.events.map((e) => e.type);
    assert.deepEqual(events, ['started','owner_takeover','instruction','returned_control','paused','resumed','ended']);
    const second = await req(app, '/api/v1/previews', { method: 'POST', body: { projectId: project.id, title: 'Second preview', previewKind: 'terminal', environment: 'synthetic', agentName: 'agent-b' } });
    assert.equal(second.status, 201);
    assert.equal((await req(app, `/api/v1/previews/${second.body.id}/revoke`, { method: 'POST', body: {} })).status, 400);
    const revoked = await req(app, `/api/v1/previews/${second.body.id}/revoke`, { method: 'POST', body: { reason: 'Synthetic revoke' } });
    assert.equal(revoked.status, 200); assert.equal(revoked.body.status, 'revoked');
  } finally { runtime.db.close(); }
});

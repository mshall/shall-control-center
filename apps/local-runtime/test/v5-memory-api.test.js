import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Personal Memory HTTP: explicit/inferred rules, scoped resolve, versions and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Memory HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const explicit = await req(app, '/api/v1/memory', { method: 'POST', body: { projectId: project.id, scope: 'project', title: 'Prefer accessibility', content: 'Always verify WCAG 2.2 AA contrast.', kind: 'explicit_owner_instruction' } });
    assert.equal(explicit.status, 201, JSON.stringify(explicit.body)); assert.equal(explicit.body.status, 'approved');
    const inferred = await req(app, '/api/v1/memory', { method: 'POST', body: { projectId: project.id, scope: 'project', title: 'Inferred density', content: 'Maybe compact density.', kind: 'inferred_preference', source: 'observation' } });
    assert.equal(inferred.body.status, 'proposed');
    assert.equal((await req(app, `/api/v1/memory/resolve?projectId=${project.id}`)).body.memories.length, 1);
    assert.equal((await req(app, `/api/v1/memory/${inferred.body.id}/approve`, { method: 'POST', body: { reason: 'Owner approves' } })).body.status, 'approved');
    assert.equal((await req(app, `/api/v1/memory/resolve?projectId=${project.id}`)).body.memories.length, 2);
    assert.equal((await req(app, `/api/v1/memory/resolve?projectId=${other.id}`)).body.memories.length, 0);
    assert.equal((await req(app, `/api/v1/memory/${explicit.body.id}?projectId=${other.id}`)).status, 404);
    const edited = await req(app, `/api/v1/memory/${explicit.body.id}`, { method: 'PATCH', body: { projectId: project.id, content: 'Always verify WCAG 2.2 AA contrast and keyboard access.' } });
    assert.equal(edited.status, 200); assert.equal(edited.body.versions.length, 2);
    const versions = await req(app, `/api/v1/memory/${explicit.body.id}/versions`);
    assert.equal(versions.body.versions.length, 2);
    const rejectedMemory = await req(app, '/api/v1/memory', { method: 'POST', body: { projectId: project.id, scope: 'project', title: 'Proposed heuristic', content: 'Maybe prefer gradients.', kind: 'historical_observation' } });
    assert.equal((await req(app, `/api/v1/memory/${rejectedMemory.body.id}/reject`, { method: 'POST', body: { reason: 'Owner disagrees' } })).body.status, 'rejected');
    assert.equal((await req(app, `/api/v1/memory/${inferred.body.id}/delete`, { method: 'POST', body: {} })).body.status, 'deleted');
    assert.equal((await req(app, '/api/v1/memory', { method: 'POST', body: { projectId: project.id, scope: 'global_engineering', title: 'Invalid scope', content: 'x' } })).status, 400);
    assert.equal((await req(app, `/api/v1/memory?projectId=${project.id}`)).body.memories.every((m) => m.projectId === project.id), true);
    assert.equal((await req(app, `/api/v1/memory/summary?projectId=${project.id}`)).status, 200);
  } finally { runtime.db.close(); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Design Studio HTTP: systems, tokens, components, annotations, review and export', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Design Studio HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/design/systems', { method: 'POST', body: { projectId: project.id, name: 'Warm Neutral HTTP', description: 'Synthetic', direction: 'Calm, accessible, premium' } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const sid = created.body.id;
    assert.equal((await req(app, `/api/v1/design/systems?projectId=${other.id}`)).body.systems.length, 0);
    assert.equal((await req(app, `/api/v1/design/systems/${sid}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${sid}/tokens`, { method: 'POST', body: { tokenType: 'made_up', name: 'x', value: '1' } })).status, 400);
    let current = await req(app, `/api/v1/design/systems/${sid}/tokens`, { method: 'POST', body: { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', darkValue: '#abcdef' } });
    assert.equal(current.status, 201);
    current = await req(app, `/api/v1/design/systems/${sid}/components`, { method: 'POST', body: { name: 'Button', purpose: 'Action', accessibilityNotes: 'Focus ring', rtlNotes: 'Mirrored' } });
    assert.equal(current.status, 201); const componentId = current.body.components[0].id;
    assert.equal((await req(app, `/api/v1/design/components/${componentId}/update`, { method: 'POST', body: { status: 'implemented', accessibilityNotes: 'Focus ring and contrast' } })).body.components[0].status, 'implemented');
    const annotated = await req(app, `/api/v1/design/systems/${sid}/annotations`, { method: 'POST', body: { pageUrl: 'http://127.0.0.1/synthetic', componentName: 'Button', selector: '.btn', viewport: '390x844', theme: 'light', language: 'en', comment: 'Improve spacing and align numbers', evidence: 'Synthetic screenshot' } });
    assert.equal(annotated.status, 201); const aid = annotated.body.annotations[0].id;
    assert.equal(annotated.body.review.readyForReview, false);
    assert.equal((await req(app, `/api/v1/design/annotations/${aid}/status`, { method: 'POST', body: { status: 'resolved' } })).body.review.readyForReview, true);
    const approved = await req(app, `/api/v1/design/systems/${sid}/approve`, { method: 'POST', body: { actor: 'owner' } });
    assert.equal(approved.body.status, 'approved');
    const exported = await req(app, `/api/v1/design/systems/${sid}/tokens/export`);
    assert.equal(exported.status, 200); assert.equal(exported.body.format, 'shall-design-tokens-v1'); assert.equal(exported.body.tokens.length, 1);
    assert.equal((await req(app, `/api/v1/design/systems/${sid}/annotations`, { method: 'POST', body: { theme: 'bad', comment: 'x' } })).status, 400);
    assert.equal((await req(app, '/api/v1/design/annotations/missing/status', { method: 'POST', body: { status: 'resolved' } })).status, 404);
  } finally { runtime.db.close(); }
});

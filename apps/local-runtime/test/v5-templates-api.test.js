import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}
const config = { productBrief: 'Synthetic template product', requirements: [{ wording: 'Synthetic requirement', classification: 'suggested_improvement' }], objectives: ['Synthetic objective'], testingStrategy: ['Synthetic tests'], acceptanceCriteria: ['Synthetic acceptance criterion'] };

test('V5 Startup Templates HTTP: built-ins, preview, custom versions, export/import and instantiate project/spec', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const list = await req(app, '/api/v1/templates');
    assert.equal(list.status, 200); assert.ok(list.body.templates.length >= 5);
    const saas = list.body.templates.find((t) => t.category === 'saas' && t.builtin);
    const preview = await req(app, `/api/v1/templates/${saas.id}/preview`);
    assert.equal(preview.status, 200); assert.equal(preview.body.sideEffects, 'none');
    assert.equal((await req(app, '/api/v1/templates/missing')).status, 404);
    const created = await req(app, '/api/v1/templates', { method: 'POST', body: { name: 'HTTP Custom Template', category: 'custom', description: 'Synthetic', config } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); assert.equal(created.body.version, 1);
    const v2 = await req(app, `/api/v1/templates/${created.body.id}/versions`, { method: 'POST', body: { config: { ...config, productBrief: 'Updated HTTP brief' } } });
    assert.equal(v2.status, 201, JSON.stringify(v2.body)); assert.equal(v2.body.version, 2);
    const dup = await req(app, `/api/v1/templates/${created.body.id}/duplicate`, { method: 'POST', body: { name: 'HTTP Custom Copy' } });
    assert.equal(dup.status, 201); assert.equal(dup.body.name, 'HTTP Custom Copy');
    const exported = await req(app, `/api/v1/templates/${created.body.id}/export`);
    assert.equal(exported.body.format, 'shall-template-v1');
    const imported = await req(app, '/api/v1/templates/import', { method: 'POST', body: { template: exported.body, name: 'HTTP Imported Template' } });
    assert.equal(imported.status, 201, JSON.stringify(imported.body)); assert.equal(imported.body.name, 'HTTP Imported Template');
    const instantiated = await req(app, `/api/v1/templates/${saas.id}/instantiate`, { method: 'POST', body: { name: 'Synthetic Template Company', workspaceId: runtime.bootstrap.workspaceId } });
    assert.equal(instantiated.status, 201, JSON.stringify(instantiated.body));
    assert.equal(instantiated.body.project.name, 'Synthetic Template Company'); assert.equal(instantiated.body.project.template_id, saas.id);
    assert.equal(instantiated.body.specification.status, 'DRAFT');
    const specs = await req(app, `/api/v1/specs?projectId=${instantiated.body.project.id}`);
    assert.equal(specs.body.specs.length, 1); assert.equal(specs.body.specs[0].projectId, instantiated.body.project.id);
    assert.ok(instantiated.body.specification.requirements.every((r) => r.classification !== 'owner_requested'));
    assert.equal((await req(app, '/api/v1/templates/missing/instantiate', { method: 'POST', body: { name: 'No template', workspaceId: runtime.bootstrap.workspaceId } })).status, 404);
    assert.equal((await req(app, '/api/v1/templates', { method: 'POST', body: { name: 'Bad', category: 'bad', config } })).status, 400);
  } finally { runtime.db.close(); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 session handoff HTTP coexists with V3 provider handoff routes and enforces ownership', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Handoff HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Continue handoff work', mode: 'plan', queueOnly: true } });
    const created = await req(app, '/api/v1/context-handoffs', { method: 'POST', body: { projectId: project.id, promptId: prompt.body.id, targetAgent: 'deepseek', exclusions: 'Production operations', dataClassification: 'project_confidential' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id; assert.equal(created.body.version, 1);
    assert.equal(created.body.package.permissions.authorizationGranted, false);
    assert.equal(created.body.package.resourceBudget.maxSpendUsd, 0);
    assert.equal((await req(app, `/api/v1/context-handoffs?projectId=${project.id}`)).body.handoffs.length, 1);
    assert.equal((await req(app, `/api/v1/context-handoffs?projectId=${other.id}`)).body.handoffs.length, 0);
    assert.equal((await req(app, `/api/v1/context-handoffs/${id}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/context-handoffs/${id}/claim`, { method: 'POST', body: { agent: 'wrong-agent' } })).status, 400);
    assert.equal((await req(app, `/api/v1/context-handoffs/${id}/claim`, { method: 'POST', body: { agent: 'deepseek' } })).body.status, 'claimed');
    assert.equal((await req(app, `/api/v1/context-handoffs/${id}/verify`)).body.valid, true);
    assert.equal((await req(app, `/api/v1/context-handoffs/${id}/revoke`, { method: 'POST', body: { reason: 'Synthetic revocation' } })).body.status, 'revoked');
    const events = await req(app, `/api/v1/context-handoffs/${id}/events`);
    assert.deepEqual(events.body.events.map((e) => e.type), ['created','claimed','revoked']);
    assert.equal((await req(app, `/api/v1/context-handoffs/${id}/claim`, { method: 'POST', body: { agent: 'deepseek' } })).status, 400);
    // Existing V3 interactive-provider handoff namespace must remain intact.
    const legacy = await req(app, `/api/v1/handoffs?projectId=${project.id}`);
    assert.equal(legacy.status, 200); assert.ok(Array.isArray(legacy.body.handoffs));
  } finally { runtime.db.close(); }
});

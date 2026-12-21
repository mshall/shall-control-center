import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Diagnose Shall HTTP: live checks, repair suggestions and project scope validation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Diagnose Project' } })).body.project;
    const result = await req(app, '/api/v1/health/diagnose');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(['healthy','attention','critical'].includes(result.body.status));
    const integrity = result.body.checks.find((c) => c.id === 'database_integrity');
    assert.equal(integrity.status, 'ok');
    assert.equal(result.body.facts.migrations, 62);
    assert.ok(result.body.checks.some((c) => c.id === 'backup'));
    assert.ok(Array.isArray(result.body.repairs));
    assert.ok(result.body.checks.some((c) => c.id === 'scheduler'));
    assert.match(result.body.policy, /no arbitrary score/);
    const scoped = await req(app, `/api/v1/health/diagnose?projectId=${project.id}`);
    assert.equal(scoped.status, 200); assert.equal(scoped.body.projectId, project.id);
    const bad = await req(app, '/api/v1/health/diagnose?projectId=missing');
    assert.equal(bad.status, 404);
  } finally { runtime.db.close(); }
});

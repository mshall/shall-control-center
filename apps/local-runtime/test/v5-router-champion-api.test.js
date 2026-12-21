import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 router HTTP consumes promoted champion and accepts explicit taskCategory', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Router Champion API Project' } })).body.project;
    db.prepare("INSERT INTO work_items (id,project_id,kind,title) VALUES ('wi_champ_api',?, 'feature', 'Build champion-aware API')").run(project.id);
    db.prepare("INSERT INTO models (id,source,identifier,lifecycle) VALUES ('m_primary','ollama','qwen3-coder:30b','active')").run();
    db.prepare("INSERT INTO models (id,source,identifier,lifecycle) VALUES ('m_champ','ollama','qwen2.5-coder:7b','active')").run();
    db.prepare("INSERT INTO model_scores (model_id,level,total) VALUES ('m_primary','verified',91.5)").run();
    db.prepare("INSERT INTO model_scores (model_id,level,total) VALUES ('m_champ','verified',85)").run();
    db.prepare("INSERT INTO model_champions (task_category,model_identifier,model_version,promoted_at,updated_at) VALUES ('code_generation','qwen2.5-coder:7b','2',?,?)").run('2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    db.prepare("INSERT INTO model_champions (task_category,model_identifier,model_version,promoted_at,updated_at) VALUES ('testing','qwen2.5-coder:7b','2',?,?)").run('2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    const routed = await req(app, `/api/v1/flow/wi_champ_api/route`, { method: 'POST', body: { projectId: project.id, taskCategory: 'testing' } });
    assert.equal(routed.status, 201, JSON.stringify(routed.body));
    assert.equal(routed.body.decision, 'route_local_model');
    assert.equal(routed.body.capacity.identifier, 'qwen2.5-coder:7b');
    assert.equal(routed.body.capacity.champion, true);
    assert.equal(routed.body.capacity.taskCategory, 'testing');
    assert.match(routed.body.rationale.join(' '), /model champion for "testing"/);
    const latest = await req(app, `/api/v1/flow/wi_champ_api/routing?projectId=${project.id}`);
    assert.equal(latest.status, 200);
    assert.equal(latest.body.capacity.champion, true);
    assert.equal((await req(app, `/api/v1/flow/wi_champ_api/route`, { method: 'POST', body: { projectId: project.id, taskCategory: 'made_up' } })).status, 400);
  } finally { runtime.db.close(); }
});

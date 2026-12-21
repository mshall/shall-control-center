import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Challenger HTTP: structured points, independent review, owner decision and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Challenger HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/challenger/reviews', { method: 'POST', body: { projectId: project.id, title: 'Challenge launch readiness', decision: 'Launch next month with current pricing', context: 'Synthetic business proposal' } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const id = created.body.id;
    assert.equal(created.body.status, 'draft');
    assert.equal((await req(app, `/api/v1/challenger/reviews?projectId=${other.id}`)).body.reviews.length, 0);
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}`, { method: 'PATCH', body: { projectId: other.id, title: 'Cross-project' } })).status, 404);
    const p1 = await req(app, `/api/v1/challenger/reviews/${id}/points`, { method: 'POST', body: { type: 'assumption', statement: 'Clinics will pay monthly', factClass: 'opinion', confidence: 0.4 } });
    assert.equal(p1.status, 201); assert.equal(p1.body.typeCounts.assumption, 1);
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}/points`, { method: 'POST', body: { type: 'made_up', statement: 'Bad' } })).status, 400);
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}/submit`, { method: 'POST', body: { reviewer: 'owner', independenceStatement: 'Self review' } })).status, 400);
    const submitted = await req(app, `/api/v1/challenger/reviews/${id}/submit`, { method: 'POST', body: { reviewer: 'independent-reviewer', independenceStatement: 'No authoring role' } });
    assert.equal(submitted.status, 200); assert.equal(submitted.body.status, 'review'); assert.equal(submitted.body.independent, true);
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}/decide`, { method: 'POST', body: { outcome: 'maybe' } })).status, 400);
    const decided = await req(app, `/api/v1/challenger/reviews/${id}/decide`, { method: 'POST', body: { outcome: 'revise', decidedBy: 'owner', conditions: 'Validate pricing with 5 clinics' } });
    assert.equal(decided.status, 200); assert.equal(decided.body.status, 'decided'); assert.equal(decided.body.outcome, 'revise');
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}`, { method: 'PATCH', body: { title: 'Late edit' } })).status, 400);
    assert.equal((await req(app, `/api/v1/challenger/reviews/${id}/points`, { method: 'POST', body: { type: 'recommendation', statement: 'Late point' } })).status, 400);
    assert.equal((await req(app, `/api/v1/challenger/summary?projectId=${project.id}`)).body.byOutcome.revise, 1);
  } finally { runtime.db.close(); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}
const classificationRequirements = [
  { key: 'R1', wording: 'Monthly and yearly subscriptions', classification: 'owner_requested' },
  { key: 'R2', wording: 'Add annual discount badge', classification: 'suggested_improvement' },
  { key: 'R3', wording: 'Decide invoice support', classification: 'unresolved_decision' },
  { key: 'R4', wording: 'Enterprise SSO is out of scope', classification: 'out_of_scope' },
];

test('V5 Smart Spec HTTP: classification, workflow, versions, mission conversion and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Spec HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/specs', { method: 'POST', body: { projectId: project.id, title: 'Provider subscriptions', idea: 'I want monthly and yearly subscriptions for healthcare providers.', sections: { objective: 'Subscription billing', businessJustification: 'Recurring revenue', functionalRequirements: 'Monthly/yearly billing', acceptanceCriteria: ['Subscriptions verified'] }, requirements: classificationRequirements } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const id = created.body.id;
    assert.equal(created.body.status, 'DRAFT'); assert.equal(created.body.classificationCounts.suggested_improvement, 1);
    assert.equal(created.body.classificationCounts.unresolved_decision, 1);
    assert.equal((await req(app, `/api/v1/specs?projectId=${other.id}`)).body.specs.length, 0);
    assert.equal((await req(app, `/api/v1/specs/${id}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/specs/${id}`, { method: 'PATCH', body: { projectId: other.id, title: 'Cross-project edit' } })).status, 404);
    assert.equal((await req(app, '/api/v1/specs', { method: 'POST', body: { projectId: project.id, title: 'Bad section', idea: 'Idea', sections: { madeUp: 'x' } } })).status, 400);
    assert.equal((await req(app, `/api/v1/specs/${id}/transition`, { method: 'POST', body: { to: 'REVIEW' } })).body.status, 'REVIEW');
    assert.equal((await req(app, `/api/v1/specs/${id}/transition`, { method: 'POST', body: { to: 'APPROVE' } })).status, 400);
    const resolved = await req(app, `/api/v1/specs/${id}`, { method: 'PATCH', body: { projectId: project.id, requirements: classificationRequirements.filter((r) => r.key !== 'R3') } });
    assert.equal(resolved.status, 200); assert.equal(resolved.body.version, 3);
    assert.equal((await req(app, `/api/v1/specs/${id}/transition`, { method: 'POST', body: { to: 'APPROVE', actor: 'agent' } })).status, 400);
    const approved = await req(app, `/api/v1/specs/${id}/transition`, { method: 'POST', body: { to: 'APPROVE', actor: 'owner', evidence: 'Owner approved synthetic spec' } });
    assert.equal(approved.status, 200); assert.equal(approved.body.status, 'APPROVE'); assert.equal(approved.body.approvedBy, 'owner');
    assert.equal((await req(app, `/api/v1/specs/${id}`, { method: 'PATCH', body: { title: 'No silent edit' } })).status, 400);
    const versions = await req(app, `/api/v1/specs/${id}/versions`);
    assert.equal(versions.body.versions.length, 4);
    const mission = await req(app, `/api/v1/specs/${id}/mission`, { method: 'POST', body: { projectId: project.id, actor: 'owner' } });
    assert.equal(mission.status, 201, JSON.stringify(mission.body)); assert.equal(mission.body.spec.missionId, mission.body.mission.id);
    assert.match(mission.body.mission.scope, /Monthly and yearly subscriptions/);
    assert.doesNotMatch(mission.body.mission.scope, /Add annual discount badge/);
    assert.match(mission.body.mission.exclusions, /Enterprise SSO is out of scope/);
    assert.equal((await req(app, `/api/v1/specs/${id}/mission`, { method: 'POST', body: { projectId: project.id } })).status, 400);
    assert.equal((await req(app, `/api/v1/specs/${id}/versions?projectId=${other.id}`)).status, 404);
  } finally { runtime.db.close(); }
});

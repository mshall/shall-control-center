import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}
const evidence = (dimension, evidenceType, reference) => ({ dimension, evidenceType, reference, summary: 'Synthetic evidence', sourceRevision: 'rev-1', environment: 'synthetic-test', observedAt: new Date().toISOString(), freshnessTtlSeconds: 86400, confidence: 0.9 });

test('V5 Reality HTTP: evidence matrix, stale revision, proof, incidents and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Reality HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/reality/capabilities', { method: 'POST', body: { projectId: project.id, featureKey: 'appointment-booking', name: 'Appointment Booking', businessOutcome: 'Book without conflicts', currentRevision: 'rev-1', environment: 'synthetic-test' } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const id = created.body.id;
    assert.equal(created.body.state, 'proposed');
    assert.equal((await req(app, `/api/v1/reality/capabilities/${id}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/reality/capabilities/${id}/evidence`, { method: 'POST', body: { ...evidence('implementation','commit','abc1234'), projectId: other.id } })).status, 404);
    assert.equal((await req(app, `/api/v1/reality/capabilities/${id}/evidence`, { method: 'POST', body: evidence('made_up','commit','abc1234') })).status, 400);
    let current = await req(app, `/api/v1/reality/capabilities/${id}/evidence`, { method: 'POST', body: evidence('requirements','source_reference','requirements.md') });
    assert.equal(current.status, 201); assert.equal(current.body.state, 'specified');
    current = await req(app, `/api/v1/reality/capabilities/${id}/evidence`, { method: 'POST', body: evidence('implementation','commit','abc1234') });
    assert.equal(current.body.state, 'implemented');
    current = await req(app, `/api/v1/reality/capabilities/${id}/evidence`, { method: 'POST', body: evidence('integration','api_verification','api.json') });
    assert.equal(current.body.state, 'connected');
    current = await req(app, `/api/v1/reality/capabilities/${id}/evidence`, { method: 'POST', body: evidence('implementation','test_execution','tests.log') });
    assert.equal(current.body.state, 'test_passing');
    const proof = await req(app, `/api/v1/reality/capabilities/${id}/proof`);
    assert.equal(proof.status, 200); assert.equal(proof.body.proof.length, 4); assert.equal(proof.body.verifiedState, 'test_passing');
    const stale = await req(app, `/api/v1/reality/capabilities/${id}/revision`, { method: 'POST', body: { revision: 'rev-2' } });
    assert.equal(stale.status, 200); assert.equal(stale.body.state, 'proposed'); assert.equal(stale.body.freshness.stale, 4);
    const list = await req(app, `/api/v1/reality/capabilities?projectId=${project.id}`);
    assert.equal(list.body.capabilities.length, 1);
    assert.equal((await req(app, `/api/v1/reality/capabilities?projectId=${other.id}`)).body.capabilities.length, 0);
    const incident = await req(app, `/api/v1/reality/capabilities/${id}/incident`, { method: 'POST', body: { state: 'regressed', reason: 'Synthetic regression detected' } });
    assert.equal(incident.body.state, 'regressed');
    const readiness = await req(app, `/api/v1/reality/readiness?projectId=${project.id}`);
    assert.equal(readiness.status, 200); assert.equal(readiness.body.ready, false);
    assert.ok(readiness.body.reasons.some((r) => r.includes('regressed')));
    assert.match(readiness.body.policy, /no arbitrary score/);
  } finally { runtime.db.close(); }
});

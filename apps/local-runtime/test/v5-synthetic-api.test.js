import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}
const persona = (projectId) => ({ projectId, name: 'Synthetic Novice Owner', role: 'Owner', goals: ['Complete onboarding'], experienceLevel: 'novice', language: 'en', device: 'mobile', permissions: ['synthetic project'], expectedWorkflows: ['Onboarding'], expectedOutcomes: ['Complete'], allowedTestData: 'Synthetic only' });

test('V5 Synthetic Personas HTTP: profiles, run result, labels, summary and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Synthetic HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/synthetic/personas', { method: 'POST', body: persona(project.id) });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const pid = created.body.id;
    assert.equal(created.body.experienceLevel, 'novice'); assert.deepEqual(created.body.goals, ['Complete onboarding']);
    assert.equal((await req(app, `/api/v1/synthetic/personas?projectId=${project.id}`)).body.personas.length, 1);
    assert.equal((await req(app, `/api/v1/synthetic/personas?projectId=${other.id}`)).body.personas.length, 0);
    assert.equal((await req(app, `/api/v1/synthetic/personas/${pid}?projectId=${other.id}`)).status, 404);
    const run = await req(app, '/api/v1/synthetic/runs', { method: 'POST', body: { projectId: project.id, personaId: pid, title: 'Synthetic onboarding', environment: 'synthetic-test', applicationUrl: 'http://127.0.0.1/synthetic' } });
    assert.equal(run.status, 201, JSON.stringify(run.body)); const rid = run.body.id;
    assert.equal(run.body.status, 'planned'); assert.equal(run.body.labels.notHumanResearch, true);
    assert.equal((await req(app, `/api/v1/synthetic/runs/${rid}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/synthetic/runs/${rid}/result`, { method: 'POST', body: { taskSuccess: true, interactions: 5, durationMs: 1000 } })).status, 400);
    assert.equal((await req(app, `/api/v1/synthetic/runs/${rid}/result`, { method: 'POST', body: { projectId: other.id, taskSuccess: true, interactions: 5, durationMs: 1000, evidence: 'x' } })).status, 404);
    const result = await req(app, `/api/v1/synthetic/runs/${rid}/result`, { method: 'POST', body: { taskSuccess: true, interactions: 5, durationMs: 12345, validationFailures: 1, accessibilityIssues: 'Synthetic text-size issue', evidence: 'Synthetic evidence with screenshot path', notes: 'Automated synthetic persona result, not human research' } });
    assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.body.status, 'completed'); assert.equal(result.body.labels.notHumanResearch, true);
    assert.equal((await req(app, `/api/v1/synthetic/runs/${rid}/result`, { method: 'POST', body: { taskSuccess: false, interactions: 1, durationMs: 1, evidence: 'late' } })).status, 400);
    const summary = await req(app, `/api/v1/synthetic/summary?projectId=${project.id}`);
    assert.equal(summary.status, 200); assert.equal(summary.body.personas, 1); assert.equal(summary.body.completedRuns, 1);
    assert.equal(summary.body.taskSuccessRate.numerator, 1); assert.equal(summary.body.taskSuccessRate.denominator, 1);
    assert.match(summary.body.note, /not genuine human usability research/);
    assert.equal((await req(app, `/api/v1/synthetic/runs?projectId=${project.id}`)).body.runs.length, 1);
    assert.equal((await req(app, '/api/v1/synthetic/personas', { method: 'POST', body: persona(project.id) })).status, 201);
    assert.equal((await req(app, '/api/v1/synthetic/personas', { method: 'POST', body: { ...persona(project.id), experienceLevel: 'bad' } })).status, 400);
  } finally { runtime.db.close(); }
});

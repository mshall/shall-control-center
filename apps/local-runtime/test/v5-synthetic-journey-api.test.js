import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, body: data };
}
test('V5 synthetic runner HTTP: plan steps, observed checks, skip, finish and project scope', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Journey API' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other journey project' } })).body.project;
    const persona = (await req(app, '/api/v1/synthetic/personas', { method: 'POST', body: { projectId: project.id, name: 'Runner persona', role: 'QA', goals: [], experienceLevel: 'novice', language: 'en', permissions: [] } })).body;
    const run = (await req(app, '/api/v1/synthetic/runs', { method: 'POST', body: { projectId: project.id, personaId: persona.id, title: 'Local journey', environment: 'synthetic-test' } })).body;
    assert.equal(run.status, 'planned');
    assert.equal((await req(app, `/api/v1/synthetic/runs/${run.id}/journey?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/synthetic/runs/${run.id}/journey`)).body.journey, null);
    const steps = [{ key: 'landing', title: 'Landing visible', kind: 'check', expect: { op: 'equals', value: 'ready' } }, { key: 'proof', title: 'Owner evidence', kind: 'evidence' }, { key: 'optional', title: 'Skipped note', kind: 'evidence' }];
    assert.equal((await req(app, `/api/v1/synthetic/runs/${run.id}/journey`, { method: 'POST', body: { steps, projectId: other.id } })).status, 404);
    const plan = await req(app, `/api/v1/synthetic/runs/${run.id}/journey`, { method: 'POST', body: { steps, stopOnFailure: false } });
    assert.equal(plan.status, 201, JSON.stringify(plan.body)); assert.equal(plan.body.journey.runner, 'local_deterministic_checks'); assert.equal(plan.body.journey.steps.length, 3);
    const pass = await req(app, `/api/v1/synthetic/runs/${run.id}/journey/steps/landing`, { method: 'POST', body: { observed: 'ready', evidence: 'owner observed ready', note: 'synthetic run' } });
    assert.equal(pass.status, 201, JSON.stringify(pass.body)); assert.equal(pass.body.journey.steps[0].status, 'passed');
    assert.equal((await req(app, `/api/v1/synthetic/runs/${run.id}/journey/steps/proof`, { method: 'POST', body: { evidence: 'receipt screenshot ref' } })).body.journey.steps[1].status, 'passed');
    const skipped = await req(app, `/api/v1/synthetic/runs/${run.id}/journey/steps/optional/skip`, { method: 'POST', body: { reason: 'not needed for synthetic route check' } });
    assert.equal(skipped.status, 201, JSON.stringify(skipped.body)); assert.equal(skipped.body.journey.steps[2].status, 'skipped');
    assert.equal((await req(app, `/api/v1/synthetic/runs/${run.id}/journey/finish`, { method: 'POST', body: { interactions: 3, durationMs: 1200, projectId: other.id } })).status, 404);
    const finished = await req(app, `/api/v1/synthetic/runs/${run.id}/journey/finish`, { method: 'POST', body: { interactions: 3, durationMs: 1200, recordedBy: 'owner' } });
    assert.equal(finished.status, 200, JSON.stringify(finished.body)); assert.equal(finished.body.status, 'completed'); assert.equal(finished.body.taskSuccess, false); assert.equal(finished.body.journey.labels.browserExecuted, false);
    const journey = await req(app, `/api/v1/synthetic/runs/${run.id}/journey`);
    assert.equal(journey.body.journey.finishedAt !== null, true); assert.equal(journey.body.journey.labels.syntheticOnly, true);
    assert.equal((await req(app, `/api/v1/synthetic/runs/${run.id}/result`, { method: 'POST', body: { taskSuccess: true, interactions: 1, durationMs: 1, evidence: 'should reject completed journey' } })).status, 400);
  } finally { runtime.db.close(); }
});

test('V5 synthetic journey UI: plan/record/skip/finish modal is wired with explicit synthetic-only limits', () => {
  const ui = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const needle of ['data-synthetic-journey="${esc(r.id)}"', 'if (t.dataset.syntheticJourney) { openSyntheticJourneyModal(t.dataset.syntheticJourney)', 'async function openSyntheticJourneyModal(runId)', 'Plan local synthetic journey', '/journey${projectQuery()}', 'steps/${encodeURIComponent(b.dataset.sjRecord)}', '/skip`', '/journey/finish`', 'Not a browser/emulator run or human research.', 'Interaction and duration metrics default to 0; this is not a browser run.']) assert.ok(ui.includes(needle), needle);
});

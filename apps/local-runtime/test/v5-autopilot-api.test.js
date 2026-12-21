import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Autopilot HTTP: gap analysis, evidence-gated correction status, plan and stop', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Autopilot HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Build autopilot gaps', mode: 'plan', queueOnly: true } });
    const promptId = prompt.body.id;
    db.prepare("UPDATE prompt_runs SET status='completed' WHERE id=?").run(promptId);
    db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('ac1',?,?,'Must be verified',100,100,'pending')").run(promptId, project.id);
    db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('rq1',?,?,'R1','Must have tests','implemented')").run(promptId, project.id);
    const created = await req(app, '/api/v1/autopilot/analyze', { method: 'POST', body: { projectId: project.id, config: { maxCorrectionCycles: 2 } } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const run = created.body;
    assert.equal(run.status, 'open'); assert.ok(run.gapCount >= 2);
    assert.ok(run.gaps.some((g) => g.gapType === 'criterion_pending'));
    assert.ok(run.gaps.some((g) => g.gapType === 'missing_tests'));
    assert.equal((await req(app, `/api/v1/autopilot/runs?projectId=${other.id}`)).body.runs.length, 0);
    assert.equal((await req(app, '/api/v1/autopilot/analyze', { method: 'POST', body: { projectId: project.id, config: { maxSpendUsd: 10 } } })).status, 400);
    const gap = run.gaps[0];
    assert.equal((await req(app, `/api/v1/autopilot/gaps/${gap.id}`, { method: 'PATCH', body: { status: 'corrected' } })).status, 400);
    assert.equal((await req(app, `/api/v1/autopilot/gaps/${gap.id}`, { method: 'PATCH', body: { status: 'corrected', correctivePromptId: promptId } })).body.status, 'corrected');
    assert.equal((await req(app, `/api/v1/autopilot/gaps/${gap.id}`, { method: 'PATCH', body: { status: 'verified' } })).status, 400);
    const plan = await req(app, `/api/v1/autopilot/runs/${run.id}/plan`);
    assert.equal(plan.status, 200); assert.equal(plan.body.correctivePlan.executionStatus, 'plan_only_not_executed'); assert.equal(plan.body.correctivePlan.maxSpendUsd, 0);
    assert.equal((await req(app, `/api/v1/autopilot/runs/${run.id}/stop`, { method: 'POST', body: { reason: 'Synthetic owner stop' } })).body.status, 'stopped');
    assert.equal((await req(app, `/api/v1/autopilot/summary?projectId=${project.id}`)).status, 200);
  } finally { runtime.db.close(); }
});

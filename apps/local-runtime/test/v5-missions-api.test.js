import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Missions HTTP: lifecycle, evidence gates, immutable history and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Mission Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/missions', { method: 'POST', body: {
      projectId: project.id, title: 'V5 mission lifecycle', businessJustification: 'Synthetic mission',
      scope: 'Project-scoped only', exclusions: 'Production operations', successCriteria: ['Lifecycle evidence complete'],
      baseline: 'Lifecycle fields absent', currentState: 'Mission foundation implemented', targetState: 'Transitions verified',
      autonomyLevel: 'L1', workforce: ['independent-reviewer'], authorizedWorkspaces: ['synthetic-workspace'],
      authorizedRepositories: ['synthetic-repo'], riskAppetite: 'low', verificationPolicy: 'Independent verification required',
      stopConditions: 'Owner denies scope; any additional spend', escalationPolicy: 'Ask owner', resourceLimits: { maxSpendUsd: 0 },
      budget: '$0 additional', deadline: '2026-12-31',
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;
    assert.equal(created.body.missionStatus, 'draft'); assert.equal(created.body.history.length, 1);
    assert.equal((await req(app, `/api/v1/missions?projectId=${project.id}`)).body.missions.length, 1);
    assert.equal((await req(app, `/api/v1/missions?projectId=${other.id}`)).body.missions.length, 0);
    assert.equal((await req(app, `/api/v1/missions/${id}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/missions/${id}`, { method: 'POST', body: { to: 'active' } })).status, 404);
    assert.equal((await req(app, `/api/v1/missions/${id}/transition`, { method: 'POST', body: { to: 'active' } })).status, 400);
    for (const to of ['assessing','planning','ready','active','monitoring','reviewing']) {
      const t = await req(app, `/api/v1/missions/${id}/transition`, { method: 'POST', body: { to, note: `Advance to ${to}` } });
      assert.equal(t.status, 200, `${to}: ${JSON.stringify(t.body)}`); assert.equal(t.body.missionStatus, to);
    }
    assert.equal((await req(app, `/api/v1/missions/${id}/transition`, { method: 'POST', body: { to: 'verified' } })).status, 400);
    const verified = await req(app, `/api/v1/missions/${id}/transition`, { method: 'POST', body: { to: 'verified', evidence: 'Independent review log verified' } });
    assert.equal(verified.status, 200); assert.equal(verified.body.missionStatus, 'verified');
    const completed = await req(app, `/api/v1/missions/${id}/transition`, { method: 'POST', body: { to: 'completed', evidence: 'All success criteria verified' } });
    assert.equal(completed.status, 200); assert.equal(completed.body.status, 'completed');
    assert.equal((await req(app, `/api/v1/missions/${id}`, { method: 'PATCH', body: { title: 'No silent change' } })).status, 400);
    const history = await req(app, `/api/v1/missions/${id}/history`);
    assert.equal(history.status, 200); assert.ok(history.body.history.length >= 8);
    assert.equal(history.body.history[history.body.history.length - 1].type, 'status_changed');

    const second = await req(app, '/api/v1/missions', { method: 'POST', body: { projectId: project.id, title: 'Replanning mission', successCriteria: ['Initial scope'], scope: 'Initial scope' } });
    const replanned = await req(app, `/api/v1/missions/${second.body.id}/replan`, { method: 'POST', body: { reason: 'Owner approved added acceptance criterion', changes: { successCriteria: ['Initial scope', 'Added criterion'], scope: 'Approved revised scope' } } });
    assert.equal(replanned.status, 200); assert.deepEqual(replanned.body.successCriteria, ['Initial scope', 'Added criterion']);
    const rp = replanned.body.history.find((e) => e.type === 'replanned');
    assert.ok(rp); assert.deepEqual(rp.detail.before.successCriteria, ['Initial scope']);
    assert.equal(rp.actor, 'owner');
    assert.equal((await req(app, `/api/v1/missions/${second.body.id}`, { method: 'PATCH', body: { projectId: other.id, title: 'Cross-project edit' } })).status, 404);
  } finally { runtime.db.close(); }
});

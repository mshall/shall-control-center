import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Outcome Economics HTTP: evidence-bearing outcomes, classed usage and cost basis', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Outcome HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const out = await req(app, '/api/v1/outcome-economics/outcomes', { method: 'POST', body: { projectId: project.id, outcomeType: 'verified_requirement', agent: 'agent-a', provider: 'local', model: 'qwen', role: 'engineer', taskType: 'implementation', evidence: 'Independent evidence', verifiedBy: 'reviewer' } });
    assert.equal(out.status, 201, JSON.stringify(out.body)); assert.equal(out.body.outcomeType, 'verified_requirement');
    assert.equal((await req(app, '/api/v1/outcome-economics/outcomes', { method: 'POST', body: { projectId: project.id, outcomeType: 'bad', evidence: 'x', verifiedBy: 'r' } })).status, 400);
    assert.equal((await req(app, '/api/v1/outcome-economics/outcomes', { method: 'POST', body: { projectId: project.id, outcomeType: 'verified_feature', evidence: '', verifiedBy: 'r' } })).status, 400);
    const u1 = await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'actual_billed', amountUsd: 1.5, tokensInput: 1000, tokensOutput: 500, retryCount: 1, evidence: 'Synthetic invoice' } });
    assert.equal(u1.status, 201, JSON.stringify(u1.body)); assert.equal(u1.body.amountUsd, 1.5);
    await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'incremental_spend', amountUsd: 0.5, evidence: 'Synthetic spend' } });
    await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'allocated_subscription', amountUsd: 2.5, allocationMethod: 'documented equal-share', evidence: 'Synthetic allocation' } });
    await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'unavailable', evidence: 'Provider did not expose cost data' } });
    assert.equal((await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'allocated_subscription', amountUsd: 2, evidence: 'Missing method' } })).status, 400);
    const analytics = await req(app, `/api/v1/outcome-economics/analytics?projectId=${project.id}`);
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
    assert.equal(analytics.body.outcomes.totalVerified, 1);
    assert.equal(analytics.body.paidCostPerVerifiedOutcome, 2);
    assert.equal(analytics.body.usage.byCostClass.unavailable.count, 1);
    assert.equal(analytics.body.usage.byCostClass.allocated_subscription.amountUsd, 2.5);
    assert.match(analytics.body.paidCostBasis, /Only actual_billed/);
    assert.equal(analytics.body.dataLimitations.unavailableCostRecords, 1);
    assert.equal((await req(app, '/api/v1/outcome-economics/analytics')).status, 400);
    assert.equal((await req(app, `/api/v1/outcome-economics/outcomes?projectId=${other.id}`)).body.outcomes.length, 0);
    assert.equal((await req(app, `/api/v1/outcome-economics/analytics?projectId=${other.id}`)).body.outcomes.totalVerified, 0);
  } finally { runtime.db.close(); }
});

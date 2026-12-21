import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V4 default shell: / is Claude-inspired workspace, /classic keeps legacy dashboard', async () => {
  const runtime = setup();
  try {
    const root = await runtime.app.request('/');
    assert.equal(root.status, 200);
    const rootHtml = await root.text();
    assert.match(rootHtml, /\/v3\/client\.js/); assert.match(rootHtml, /class="v3-app"/);
    assert.match(rootHtml, /id="v3-mode-select"/);
    const client = await (await runtime.app.request('/v3/client.js')).text();
    assert.match(client, /MODE_VISIBLE/); assert.match(client, /changeMode/);
    const legacy = await runtime.app.request('/classic');
    assert.equal(legacy.status, 200);
    const legacyHtml = await legacy.text();
    assert.match(legacyHtml, /id="app"/); assert.match(legacyHtml, /Open conversation workspace/);
    const v3 = await runtime.app.request('/v3');
    assert.equal(v3.status, 200);
  } finally { runtime.db.close(); }
});

test('V4 traceability API: prompt requirements cooperate with prompt submission and requirement updates', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Traceability Project' } })).body.project;
    const created = await req(app, '/api/v1/prompts', { method: 'POST', body: {
      projectId: project.id, promptText: 'Build traceability and verification', mode: 'plan',
      requirements: ['Version the original prompt', { wording: 'Link requirements to tests and evidence', humanReadable: 'Traceable requirements' }],
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const matrix = await req(app, `/api/v1/traceability?projectId=${project.id}&promptId=${created.body.id}`);
    assert.equal(matrix.status, 200); assert.equal(matrix.body.counts.total, 2); assert.equal(matrix.body.counts.pending, 2);
    const r1 = matrix.body.rows[0];
    assert.equal(r1.requirementKey, 'R1');
    const badVerify = await req(app, `/api/v1/requirements/${r1.id}`, { method: 'PATCH', body: { status: 'verified', evidence: 'only evidence' } });
    assert.equal(badVerify.status, 400);
    const implemented = await req(app, `/api/v1/requirements/${r1.id}`, { method: 'PATCH', body: { status: 'implemented', assignedAgent: 'backend-engineer', files: ['src/a.js'] } });
    assert.equal(implemented.status, 200); assert.equal(implemented.body.status, 'implemented');
    const verified = await req(app, `/api/v1/requirements/${r1.id}`, { method: 'PATCH', body: { status: 'verified', evidence: 'Tests passed + commit', tests: ['v4-product-api'], commits: ['abc1234'], verifiedBy: 'independent-reviewer' } });
    assert.equal(verified.status, 200); assert.equal(verified.body.status, 'verified');
    const after = await req(app, `/api/v1/traceability?projectId=${project.id}`);
    assert.equal(after.body.counts.verified, 1); assert.equal(after.body.unverified.length, 1);
    const addMore = await req(app, `/api/v1/prompts/${created.body.id}/requirements`, { method: 'POST', body: { projectId: project.id, requirements: [{ key: 'R3', wording: 'Late added requirement' }] } });
    assert.equal(addMore.status, 201);
  } finally { runtime.db.close(); }
});

test('V4 objectives, verification and universal inbox HTTP journeys', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'V4 Governance Project' } })).body.project;
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Deliver launch readiness', mode: 'plan' } });
    const promptId = prompt.body.id;
    // Objectives
    const objective = await req(app, '/api/v1/objectives', { method: 'POST', body: {
      projectId: project.id, title: 'Commercial launch readiness', businessJustification: 'Synthetic objective',
      scope: 'Authorized project only', exclusions: 'Unrelated projects and production deployment',
      successCriteria: ['Independent verification complete'], budget: '$0 additional', deadline: '2026-12-31',
    } });
    assert.equal(objective.status, 201, JSON.stringify(objective.body)); assert.equal(objective.body.status, 'draft');
    const ms = await req(app, `/api/v1/objectives/${objective.body.id}/milestones`, { method: 'POST', body: { title: 'Verify everything', dueAt: '2026-12-30' } });
    assert.equal(ms.status, 201); assert.equal(ms.body.milestones.length, 1);
    const msId = ms.body.milestones[0].id;
    assert.equal((await req(app, `/api/v1/objective-milestones/${msId}`, { method: 'PATCH', body: { status: 'done' } })).status, 400);
    assert.equal((await req(app, `/api/v1/objective-milestones/${msId}`, { method: 'PATCH', body: { status: 'done', evidence: 'Independent QA evidence' } })).status, 200);
    assert.equal((await req(app, `/api/v1/objectives/${objective.body.id}`, { method: 'PATCH', body: { status: 'active' } })).body.status, 'active');
    assert.equal((await req(app, `/api/v1/objectives/${objective.body.id}`, { method: 'PATCH', body: { status: 'completed' } })).status, 400);
    assert.equal((await req(app, `/api/v1/objectives/${objective.body.id}`, { method: 'PATCH', body: { status: 'completed', evidence: 'Success criteria verified' } })).body.status, 'completed');
    assert.equal((await req(app, `/api/v1/objectives/${objective.body.id}`, { method: 'PATCH', body: { projectId: 'wrong-project', status: 'blocked' } })).status, 404);

    // Independent verification
    const run = await req(app, '/api/v1/verification/runs', { method: 'POST', body: { projectId: project.id, promptId, title: 'Independent QA of launch work', reviewer: 'independent-reviewer' } });
    assert.equal(run.status, 201); const runId = run.body.id;
    assert.equal((await req(app, `/api/v1/verification/runs/${runId}/findings`, { method: 'POST', body: { title: 'Missing evidence gate', severity: 'high' } })).status, 400);
    const finding = await req(app, `/api/v1/verification/runs/${runId}/findings`, { method: 'POST', body: { title: 'Missing evidence gate', severity: 'high', reproducibleEvidence: 'Synthetic reproduction: expected 400, got 200' } });
    assert.equal(finding.status, 201);
    assert.equal((await req(app, `/api/v1/verification/runs/${runId}/complete`, { method: 'POST', body: { reviewer: 'independent-reviewer', independenceConfirmed: true } })).status, 400);
    assert.equal((await req(app, `/api/v1/verification/findings/${finding.body.id}`, { method: 'PATCH', body: { status: 'fixed', correctivePromptId: promptId } })).status, 200);
    assert.equal((await req(app, `/api/v1/verification/runs/${runId}/complete`, { method: 'POST', body: { reviewer: 'independent-reviewer', independenceConfirmed: true } })).status, 400, 'fixed finding still needs independent verification');
    assert.equal((await req(app, `/api/v1/verification/findings/${finding.body.id}`, { method: 'PATCH', body: { status: 'verified' } })).status, 200);
    const done = await req(app, `/api/v1/verification/runs/${runId}/complete`, { method: 'POST', body: { reviewer: 'independent-reviewer', independenceConfirmed: true, summary: 'Corrective work verified' } });
    assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.status, 'completed');
    const readiness = await req(app, `/api/v1/verification/readiness?projectId=${project.id}`);
    assert.equal(readiness.status, 200); assert.equal(readiness.body.ready, true); assert.equal(readiness.body.metrics.findingsVerified, 1);

    // Universal Inbox: action item + pending approval normalize into one owner view
    const action = await req(app, '/api/v1/action-items', { method: 'POST', body: { projectId: project.id, promptId, title: 'Confirm launch scope', kind: 'decision', detail: 'Owner decision needed', options: ['approve', 'reject'] } });
    const approval = await req(app, '/api/v1/approvals', { method: 'POST', body: { kind: 'deploy_test', scope: 'project', scopeId: project.id, payload: { environment: 'synthetic' }, requestedBy: 'synthetic-agent' } });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    let inbox = await req(app, `/api/v1/inbox?projectId=${project.id}`);
    assert.equal(inbox.status, 200); assert.equal(inbox.body.counts.open, 2); assert.equal(inbox.body.counts.actions, 1); assert.equal(inbox.body.counts.approvals, 1);
    assert.equal((await req(app, `/api/v1/inbox?projectId=wrong-project`)).status, 404);
    assert.equal((await req(app, `/api/v1/action-items/${action.body.id}/resolve`, { method: 'POST', body: { status: 'resolved' } })).status, 200);
    assert.equal((await req(app, `/api/v1/approvals/${approval.body.id}/decide`, { method: 'POST', body: { decision: 'approved' } })).status, 200);
    inbox = await req(app, `/api/v1/inbox?projectId=${project.id}`);
    assert.equal(inbox.body.counts.open, 0);
  } finally { runtime.db.close(); }
});

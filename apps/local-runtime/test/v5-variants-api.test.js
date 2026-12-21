import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Variants HTTP: isolated candidates, measured comparison, selection, rejection and project isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Variants HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const created = await req(app, '/api/v1/variants/groups', { method: 'POST', body: { projectId: project.id, title: 'Onboarding variants', objective: 'Compare three onboarding flows', variantType: 'ui_design' } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const gid = created.body.id;
    assert.equal((await req(app, `/api/v1/variants/groups?projectId=${other.id}`)).body.groups.length, 0);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}?projectId=${other.id}`)).status, 404);
    const added = await req(app, `/api/v1/variants/groups/${gid}/items`, { method: 'POST', body: { label: 'A concise', agentName: 'agent-a', branch: 'variant/a' } });
    assert.equal(added.status, 201); assert.equal(added.body.variants.length, 1);
    const vid = added.body.variants[0].id;
    const bAdded = await req(app, `/api/v1/variants/groups/${gid}/items`, { method: 'POST', body: { label: 'B guided', agentName: 'agent-b' } });
    const vidB = bAdded.body.variants.find((v) => v.label === 'B guided').id;
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/items`, { method: 'POST', body: { label: 'A concise' } })).status, 400);
    assert.equal((await req(app, `/api/v1/variants/items/${vid}/measurements`, { method: 'POST', body: { metric: 'usability', value: 8, subjective: true, evidence: 'Synthetic usability evidence' } })).status, 201);
    await req(app, `/api/v1/variants/items/${vidB}/measurements`, { method: 'POST', body: { metric: 'usability', value: 9, subjective: true, evidence: 'Synthetic usability evidence' } });
    const compare = await req(app, `/api/v1/variants/groups/${gid}/compare`);
    assert.equal(compare.status, 200); assert.equal(compare.body.comparisons[0].leaders[0], vidB); assert.equal(compare.body.comparisons[0].subjective, true);
    assert.match(compare.body.policy, /No aggregate score/);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/select`, { method: 'POST', body: { variantId: vid } })).status, 400);
    const selected = await req(app, `/api/v1/variants/groups/${gid}/select`, { method: 'POST', body: { variantId: vid, reason: 'Simpler flow with acceptable measured usability' } });
    assert.equal(selected.status, 200); assert.equal(selected.body.group.selectedVariantId, vid); assert.match(selected.body.note, /No branch was merged/);
    assert.equal((await req(app, `/api/v1/variants/items/${vidB}/reject`, { method: 'POST', body: { reason: 'Late reject after selection' } })).status, 400);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/items`, { method: 'POST', body: { label: 'Late variant' } })).status, 400);
    const decisions = await req(app, `/api/v1/variants/groups/${gid}/decisions`);
    assert.equal(decisions.body.decisions.length, 1); assert.equal(decisions.body.decisions[0].action, 'selected');
  } finally { runtime.db.close(); }
});

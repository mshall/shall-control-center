import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Proactive Intelligence HTTP: project-scoped scan, findings, policy and resolution', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Proactive Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Will be blocked', mode: 'execute', queueOnly: true } });
    db.prepare("UPDATE prompt_runs SET status='blocked', error=? WHERE id=?").run('Synthetic blocked migration', prompt.body.id);
    const scan = await req(app, '/api/v1/intelligence/scan', { method: 'POST', body: { projectId: project.id } });
    assert.equal(scan.status, 200); assert.ok(scan.body.created >= 1, JSON.stringify(scan.body));
    const list = await req(app, `/api/v1/intelligence/findings?projectId=${project.id}`);
    assert.equal(list.status, 200);
    const finding = list.body.findings.find((f) => f.category === 'execution_blocked');
    assert.ok(finding, 'blocked prompt should produce a finding');
    assert.equal(finding.severity, 'medium');
    assert.equal(finding.evidence[0].type, 'prompt_run');
    assert.equal(list.body.summary.active >= 1, true);
    assert.equal((await req(app, `/api/v1/intelligence/findings?projectId=${other.id}`)).body.findings.length, 0);
    assert.equal((await req(app, '/api/v1/intelligence/scan', { method: 'POST', body: { projectId: 'missing' } })).status, 404);
    const rescan = await req(app, '/api/v1/intelligence/scan', { method: 'POST', body: { projectId: project.id } });
    assert.equal(rescan.body.created, 0);
    const manualRuns = runtime.proactiveScheduler.status().recent; assert.ok(manualRuns.some((r) => r.trigger === 'manual' && r.projectId === project.id && r.status === 'completed'));
    const converted = await req(app, `/api/v1/intelligence/findings/${finding.id}/action`, { method: 'POST', body: { projectId: project.id } }); assert.equal(converted.status, 201); assert.equal(converted.body.finding.actionItemId, converted.body.actionItem.id); assert.equal(converted.body.actionItem.kind, 'review'); assert.equal(converted.body.actionItem.requestedBy, 'proactive_finding'); assert.match(converted.body.actionItem.title, /^Review proactive finding:/);
    assert.equal((await req(app, `/api/v1/intelligence/findings/${finding.id}/action`, { method: 'POST', body: { projectId: project.id } })).status, 400);
    const policy = await req(app, `/api/v1/intelligence/findings/${finding.id}/policy`, { method: 'PATCH', body: { policy: 'recommend' } });
    assert.equal(policy.status, 200); assert.equal(policy.body.responsePolicy, 'recommend');
    assert.equal((await req(app, `/api/v1/intelligence/findings/${finding.id}`, { method: 'PATCH', body: { action: 'dismiss' } })).body.status, 'dismissed');
    assert.equal((await req(app, `/api/v1/intelligence/findings/${finding.id}`, { method: 'PATCH', body: { action: 'resolve' } })).status, 400);
    const resolved = await req(app, `/api/v1/intelligence/findings/${finding.id}`, { method: 'PATCH', body: { action: 'resolve', evidence: 'Verified fixed in regression test' } });
    assert.equal(resolved.body.status, 'resolved');
    assert.equal(resolved.body.resolutionEvidence, 'Verified fixed in regression test');
    assert.equal((await req(app, '/api/v1/intelligence/findings/missing')).status, 404);
  } finally { runtime.db.close(); }
});

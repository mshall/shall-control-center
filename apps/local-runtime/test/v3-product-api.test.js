import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V3 product API: conversation, queue-only backlog, release/pause, verified scope and action center', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'V3 API Project' } })).body.project;
    const conv = await req(app, '/api/v1/conversations', { method: 'POST', body: { projectId: project.id, title: 'Design conversation' } });
    assert.equal(conv.status, 201);
    const created = await req(app, '/api/v1/prompts', { method: 'POST', body: {
      projectId: project.id, conversationId: conv.body.id, promptText: 'Build and verify the V3 progress journey', mode: 'plan',
      priority: 'high', title: 'V3 progress journey', queueOnly: true,
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const promptId = created.body.id;
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId).status, 'waiting');
    let items = (await req(app, `/api/v1/backlog/items?projectId=${project.id}`)).body.items;
    assert.equal(items.length, 1); assert.equal(items[0].status, 'waiting'); assert.equal(items[0].ownerCategory, 'pending');
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/release`, { method: 'POST', body: { projectId: project.id } })).status, 200);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId).status, 'queued');
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/pause`, { method: 'POST', body: { projectId: project.id } })).status, 200);
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/release`, { method: 'POST', body: { projectId: project.id } })).status, 200);
    // Scheduled work stays queued but is not claimed before due time (scheduler is stopped here; field persistence is checked).
    const scheduled = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Later check', scheduledFor: new Date(Date.now() + 3600_000).toISOString(), title: 'Scheduled check' } });
    assert.equal(scheduled.status, 201);
    assert.ok(db.prepare('SELECT scheduled_for FROM prompt_runs WHERE id = ?').get(scheduled.body.id).scheduled_for);

    // Weighted acceptance scope: only evidence-backed verification yields progress.
    const add = await req(app, `/api/v1/prompts/${promptId}/criteria`, { method: 'POST', body: { projectId: project.id, criteria: [
      { criterion: 'Architecture accepted', weight: 15 }, { criterion: 'Implementation complete', weight: 25 },
      { criterion: 'Tests pass', weight: 20 }, { criterion: 'Independent verification', weight: 40 },
    ] } });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/progress?projectId=${project.id}`)).body.percent, 0);
    for (const c of add.body.criteria.slice(0, 2)) {
      const verified = await req(app, `/api/v1/criteria/${c.id}/verify`, { method: 'POST', body: { projectId: project.id, evidence: 'Synthetic evidence: commit + test log' } });
      assert.equal(verified.status, 200, JSON.stringify(verified.body));
    }
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/progress?projectId=${project.id}`)).body.percent, 40);
    assert.equal((await req(app, `/api/v1/criteria/${add.body.criteria[2].id}/verify`, { method: 'POST', body: { projectId: project.id, evidence: '' } })).status, 400);
    const addScope = await req(app, `/api/v1/prompts/${promptId}/criteria`, { method: 'POST', body: { projectId: project.id, criteria: [{ criterion: 'Added deployment check', weight: 10, addedScope: true }] } });
    assert.equal(addScope.status, 201);
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/progress?projectId=${project.id}`)).body.percent, 36.36);

    // Action required overrides the owner-facing status until resolved.
    const action = await req(app, '/api/v1/action-items', { method: 'POST', body: { projectId: project.id, promptId, title: 'Approve release candidate?', kind: 'approval', options: ['approve','reject'], requiresReauthentication: true } });
    assert.equal(action.status, 201);
    assert.equal((await req(app, `/api/v1/progress?projectId=${project.id}&category=action_required`)).body.prompts.some((p) => p.id === promptId), true);
    assert.equal((await req(app, `/api/v1/action-items/${action.body.id}/resolve`, { method: 'POST', body: { status: 'resolved' } })).status, 403);
    assert.equal((await req(app, `/api/v1/action-items/${action.body.id}/resolve`, { method: 'POST', body: { status: 'resolved', reauthenticated: true } })).status, 200);
    assert.equal((await req(app, `/api/v1/action-items/${action.body.id}/resolve`, { method: 'POST', body: { status: 'resolved', reauthenticated: true } })).status, 400);

    // Prompt editing preserves the original and revisions; cross-project access is refused.
    const edited = await req(app, `/api/v1/prompts/${promptId}`, { method: 'PATCH', body: { projectId: project.id, promptText: 'Revised instruction', title: 'Revised title' } });
    assert.equal(edited.status, 200);
    const revs = await req(app, `/api/v1/prompts/${promptId}/revisions?projectId=${project.id}`);
    assert.equal(revs.body.revisions.length, 1);
    assert.match(revs.body.revisions[0].promptText, /V3 progress journey/);
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/revisions?projectId=wrong-project`)).status, 404);
    assert.equal((await req(app, `/api/v1/prompts/${promptId}/progress?projectId=wrong-project`)).status, 404);
    const briefing = await req(app, `/api/v1/briefing?projectId=${project.id}&period=today`);
    assert.equal(briefing.status, 200, JSON.stringify(briefing.body));
    assert.equal(briefing.body.projectId, project.id);
    assert.match(briefing.body.evidencePolicy, /no AI-generated/);
    assert.ok(Array.isArray(briefing.body.sections.completed));

    // Messages endpoint returns the conversation history with safe pre-rendered rich output.
    db.prepare("UPDATE prompt_runs SET status='completed', output_text=? WHERE id=?").run('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<script>alert(1)</script>', promptId);
    const messages = await req(app, `/api/v1/conversations/${conv.body.id}/messages?projectId=${project.id}`);
    assert.equal(messages.status, 200);
    assert.equal(messages.body.messages.length, 1);
    assert.ok(messages.body.messages[0].output_html.includes('<table class="message-table">'));
    assert.ok(!/<script>alert/.test(messages.body.messages[0].output_html));
  } finally { runtime.db.close(); }
});

test('V3 product API: multiple named backlogs persist, reorder, move and safe delete', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Backlog Project' } })).body.project;
    const names = ['Shall Development', 'Kiorly Launch', 'UI/UX Improvements', 'Engineering Debt', 'Future Ideas'];
    const created = [];
    for (const name of names) created.push((await req(app, '/api/v1/backlogs', { method: 'POST', body: { name, scopeType: 'project', scopeId: project.id } })).body);
    assert.equal((await req(app, '/api/v1/backlogs')).body.backlogs.length, 6, 'five named collections plus default General');
    await req(app, '/api/v1/backlogs/reorder', { method: 'POST', body: { ids: created.map((b) => b.id).reverse() } });
    assert.equal((await req(app, '/api/v1/backlogs')).body.backlogs.find((b) => b.id === created[4].id).position, 0);
    const p = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Belongs in UI/UX', backlogId: created[2].id, queueOnly: true } });
    assert.equal((await req(app, `/api/v1/backlog/items?backlogId=${created[2].id}`)).body.items.length, 1);
    await req(app, `/api/v1/prompts/${p.body.id}/backlog`, { method: 'PATCH', body: { projectId: project.id, backlogId: created[0].id } });
    assert.equal((await req(app, `/api/v1/backlog/items?backlogId=${created[0].id}`)).body.items.length, 1);
    const del = await req(app, `/api/v1/backlogs/${created[0].id}`, { method: 'DELETE' });
    assert.equal(del.status, 200); assert.equal(del.body.movedPrompts, 1);
    assert.equal(db.prepare('SELECT backlog_id FROM prompt_runs WHERE id = ?').get(p.body.id).backlog_id, 'bl_general');
    assert.equal((await req(app, '/api/v1/backlogs/bl_general', { method: 'DELETE' })).status, 400);
    const qr = await req(app, '/api/v1/remote/qr', { method: 'POST', body: { text: 'http://127.0.0.1:3100/pair?code=ABCDEFGH' } });
    assert.equal(qr.status, 200); assert.match(qr.body.svg, /<svg/); assert.match(qr.body.svg, /<path|<rect/);
    assert.equal((await req(app, '/api/v1/remote/qr', { method: 'POST', body: { text: '' } })).status, 400);
  } finally { runtime.db.close(); }
});

test('V3 plugin registry HTTP and versioned artifacts API', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Extensibility Project' } })).body.project;
    const manifest = { id: 'synthetic-observer', name: 'Synthetic Observer', version: '1.0.0', apiVersion: '1', type: 'automation', description: 'Synthetic test', permissions: ['project:read'] };
    const installed = await req(app, '/api/v1/plugins/install', { method: 'POST', body: { manifest } });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));
    assert.equal(installed.body.plugin.enabled, false);
    assert.equal((await req(app, '/api/v1/plugins/synthetic-observer/enable', { method: 'POST', body: {} })).status, 409);
    assert.equal((await req(app, '/api/v1/plugins/synthetic-observer/configure', { method: 'PATCH', body: { interval: 60 } })).status, 404, 'unknown route is not silently accepted');
    const configured = await req(app, '/api/v1/plugins/synthetic-observer/config', { method: 'PATCH', body: { config: { interval: 60 } } });
    assert.equal(configured.status, 200); assert.equal(configured.body.config.interval, 60);
    assert.equal((await req(app, '/api/v1/plugins/synthetic-observer/enable', { method: 'POST', body: { acknowledgePermissions: true } })).status, 200);
    const updated = await req(app, '/api/v1/plugins/synthetic-observer/update', { method: 'POST', body: { manifest: { ...manifest, version: '2.0.0', permissions: ['project:read', 'artifact:write'] } } });
    assert.equal(updated.status, 200); assert.equal(updated.body.enabled, false); assert.equal(updated.body.installedVersion, '2.0.0');
    const rolled = await req(app, '/api/v1/plugins/synthetic-observer/rollback', { method: 'POST', body: { version: '1.0.0' } });
    assert.equal(rolled.status, 200); assert.equal(rolled.body.installedVersion, '1.0.0');
    assert.ok((await req(app, '/api/v1/plugins/synthetic-observer/events')).body.events.length >= 4);
    assert.equal((await req(app, '/api/v1/plugins', { method: 'DELETE' })).status, 404, 'collection delete is not a route');
    assert.equal((await req(app, '/api/v1/plugins/synthetic-observer', { method: 'DELETE' })).status, 200);
    assert.equal((await req(app, '/api/v1/plugins')).body.plugins.length, 0);

    const art = await req(app, '/api/v1/artifacts', { method: 'POST', body: { projectId: project.id, title: 'Verification report', kind: 'markdown-report', content: '# Verified\n\nAll checks passed.' } });
    assert.equal(art.status, 201, JSON.stringify(art.body));
    const v2 = await req(app, `/api/v1/artifacts/${art.body.id}/versions`, { method: 'POST', body: { projectId: project.id, content: '# Verified\n\nUpdated.' } });
    assert.equal(v2.status, 201); assert.equal(v2.body.currentVersion, 2);
    const left = await req(app, `/api/v1/artifacts/${art.body.id}`);
    assert.equal(left.status, 200); assert.ok(left.body.content.includes('Updated.'));
    const restored = await req(app, `/api/v1/artifacts/${art.body.id}/restore`, { method: 'POST', body: { projectId: project.id, version: 1 } });
    assert.equal(restored.status, 200); assert.equal(restored.body.currentVersion, 3); assert.ok(restored.body.content.includes('All checks passed.'));
    const versions = await req(app, `/api/v1/artifacts/${art.body.id}/versions?projectId=${project.id}&content=1`);
    assert.equal(versions.body.versions.length, 3);
    const download = await app.request(`/api/v1/artifacts/${art.body.id}/download?projectId=${project.id}`);
    assert.equal(download.status, 200); assert.match(download.headers.get('content-disposition'), /attachment; filename=/); assert.match(await download.text(), /All checks passed/);
    assert.equal((await req(app, '/api/v1/artifacts')).body.artifacts.length, 1);
    assert.equal((await req(app, `/api/v1/artifacts/${art.body.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await req(app, '/api/v1/artifacts')).body.artifacts.length, 0);
  } finally { runtime.db.close(); }
});

test('V3 remote command idempotency: duplicate prompt submission returns the same authoritative run', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Idempotency Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const body = { projectId: project.id, promptText: 'Submit once from a flaky phone network', mode: 'plan', commandId: 'cmd_retry_001' };
    const first = await req(app, '/api/v1/prompts', { method: 'POST', body });
    assert.equal(first.status, 201);
    const second = await req(app, '/api/v1/prompts', { method: 'POST', body });
    assert.equal(second.status, 200); assert.equal(second.body.idempotent, true); assert.equal(second.body.id, first.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?').get(project.id).c, 1);
    const conflict = await req(app, '/api/v1/prompts', { method: 'POST', body: { ...body, promptText: 'Different instruction reusing the same key' } });
    assert.equal(conflict.status, 409); assert.match(conflict.body.error, /different prompt/);
    // The same command key in another project is a separate scope; header form is accepted too.
    const otherRun = await req(app, '/api/v1/prompts', { method: 'POST', body: { ...body, projectId: other.id } });
    assert.equal(otherRun.status, 201); assert.notEqual(otherRun.body.id, first.body.id);
    const viaHeader = await app.request('/api/v1/prompts', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'header-key-1' }, body: JSON.stringify({ projectId: project.id, promptText: 'Header command' }) });
    assert.equal(viaHeader.status, 201);
    const again = await app.request('/api/v1/prompts', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'header-key-1' }, body: JSON.stringify({ projectId: project.id, promptText: 'Header command' }) });
    assert.equal(again.status, 200); assert.equal((await again.json()).idempotent, true);
  } finally { runtime.db.close(); }
});

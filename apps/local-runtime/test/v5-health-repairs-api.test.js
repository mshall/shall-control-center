import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';

function setup(options = {}) { return createApp({ dbPath: ':memory:', autoStartScheduler: false, ...options }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, body: data };
}

test('V5 Operational Trust: repair routes stay disabled by default and require explicit owner opt-in + confirm', async () => {
  const off = setup(); try {
    const caps = await req(off.app, '/api/v1/health/repairs/capabilities'); assert.equal(caps.status, 200); assert.equal(caps.body.ownerEnabled, false); assert.equal(caps.body.automaticRepairs, false);
    const denied = await req(off.app, '/api/v1/health/repairs/plans', { method: 'POST', body: { actions: ['requeue_stale_leases'] } });
    assert.ok(denied.status >= 400 && denied.status < 500, JSON.stringify(denied));
  } finally { off.db.close(); }

  const runtime = setup({ allowHealthRepairs: true }); const { app, db } = runtime; try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Repair HTTP' } })).body.project;
    db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode,lease_owner,lease_expires_at,heartbeat_at,attempts,cancel_requested,updated_at,started_at) VALUES ('stale-http',?,'stale repair fixture','running','execute','worker-1','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z',1,0,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')").run(project.id);
    const caps = await req(app, '/api/v1/health/repairs/capabilities'); assert.equal(caps.body.ownerEnabled, true); assert.deepEqual(caps.body.allowedActions, ['requeue_stale_leases', 'refresh_backup']); assert.equal(caps.body.confirmRequired, true);
    const preview = await req(app, '/api/v1/health/repairs/plans', { method: 'POST', body: { projectId: project.id, actions: ['requeue_stale_leases'], reason: 'owner preview', dryRun: true } });
    assert.equal(preview.status, 201, JSON.stringify(preview.body)); assert.equal(preview.body.status, 'preview'); assert.equal(preview.body.planId, null);
    const plan = await req(app, '/api/v1/health/repairs/plans', { method: 'POST', body: { projectId: project.id, actions: ['requeue_stale_leases'], reason: 'owner approved repair' } });
    assert.equal(plan.status, 201, JSON.stringify(plan.body)); assert.equal(plan.body.persisted, true); assert.equal(plan.body.status, 'planned'); assert.equal(typeof plan.body.planId, 'string');
    assert.equal((await req(app, `/api/v1/health/repairs/${plan.body.planId}/apply`, { method: 'POST', body: {} })).status, 400, 'confirm is required');
    const applied = await req(app, `/api/v1/health/repairs/${plan.body.planId}/apply`, { method: 'POST', body: { confirm: true, reason: 'apply stale lease requeue' } });
    assert.equal(applied.status, 200, JSON.stringify(applied.body)); assert.equal(applied.body.status, 'completed'); assert.equal(applied.body.counts.executed, 1);
    assert.equal(db.prepare("SELECT status FROM prompt_runs WHERE id='stale-http'").get().status, 'queued');
    const status = await req(app, `/api/v1/health/repairs/${plan.body.planId}`); assert.equal(status.status, 200); assert.equal(status.body.state, 'completed');
    assert.equal((await req(app, '/api/v1/health/repairs/audit?limit=10')).body.records.length > 0, true);
    const rolled = await req(app, `/api/v1/health/repairs/${plan.body.planId}/rollback`, { method: 'POST', body: { confirm: true, reason: 'owner rollback test' } });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body)); assert.equal(rolled.body.status, 'completed'); assert.equal(db.prepare("SELECT status FROM prompt_runs WHERE id='stale-http'").get().status, 'running');
  } finally { db.close(); }
});

test('V5 Operational Trust repair UI is hidden unless owner-enabled and wires preview/create/apply/rollback', () => {
  const ui = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const needle of ['const repairControls = policy.ownerEnabled ?', 'id="hrp-preview"', 'id="hrp-plan"', 'async (dryRun) =>', 'const plan = await post(\'/api/v1/health/repairs/plans\'', 'if (plan.persisted)', 'id="hrp-apply"', 'id="hrp-rollback"', '/api/v1/health/repairs/${encodeURIComponent(plan.planId)}/apply', '/api/v1/health/repairs/${encodeURIComponent(plan.planId)}/rollback', 'No automatic repairs, deletion or overwrite.']) assert.ok(ui.includes(needle), needle);
  const diag = ui.slice(ui.indexOf('async function diagnoseShall()'), ui.indexOf('const VARIANT_TYPES'));
  assert.ok(diag.includes("policy.ownerEnabled ?") && diag.includes('Repairs are disabled (diagnose-only).'));
});

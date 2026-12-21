import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function request(app, path, method = 'GET', body = undefined) {
  const res = await app.request(`http://localhost${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ } return { res, json, text };
}
function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }

test('V6 permission API enforces Manual read-only and Full Admin requires a live grant', async () => {
  const runtime = setup(); try {
    const project = (await request(runtime.app, '/api/v1/projects', 'POST', { workspaceId: runtime.bootstrap.workspaceId, name: 'V6 Permission QA', kind: 'greenfield' })).json.project;
    const base = { projectId: project.id, promptText: 'Permission gate check', queueOnly: true, mode: 'execute' };
    const manual = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, permissionMode: 'manual' });
    assert.equal(manual.res.status, 201); assert.equal(manual.json.approvalRequired, true); assert.ok(manual.json.proposalId);
    const manualRow = runtime.db.prepare('SELECT status, permission_mode, manual_proposal_id, context_json FROM prompt_runs WHERE id = ?').get(manual.json.id);
    assert.equal(manualRow.status, 'waiting'); assert.equal(manualRow.permission_mode, 'manual'); assert.equal(manualRow.manual_proposal_id, manual.json.proposalId); assert.equal(JSON.parse(manualRow.context_json).permissionProfile, 'workspace-write');
    const inbox = await request(runtime.app, `/api/v1/inbox?projectId=${project.id}`); assert.ok(inbox.json.items.some((i) => i.source === 'manual_proposal' && i.refId === manual.json.proposalId)); assert.ok(inbox.json.counts.manualProposals >= 1); assert.match(inbox.json.items.find((i) => i.refId === manual.json.proposalId).detail, /Requested action: Permission gate check/);
    const approveManual = await request(runtime.app, `/api/v1/permission-proposals/${manual.json.proposalId}/decide`, 'POST', { decision: 'approve_once', note: 'owner reviewed exact scope' });
    assert.equal(approveManual.res.status, 200); assert.equal(approveManual.json.proposal.state, 'approved'); assert.equal(approveManual.json.promptStatus, 'queued');
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(manual.json.id).status, 'queued');
    const rejectedPrompt = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, promptText: 'Reject this manual action', permissionMode: 'manual' });
    assert.equal(rejectedPrompt.res.status, 201); assert.equal(rejectedPrompt.json.approvalRequired, true);
    const rejected = await request(runtime.app, `/api/v1/permission-proposals/${rejectedPrompt.json.proposalId}/decide`, 'POST', { decision: 'reject', note: 'do not change files' });
    assert.equal(rejected.json.proposal.state, 'rejected'); assert.equal(rejected.json.promptStatus, 'cancelled');
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(rejectedPrompt.json.id).status, 'cancelled');
    const manualAsk = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, mode: 'ask', permissionMode: 'manual', promptText: 'Manual read only question' });
    assert.equal(manualAsk.res.status, 201); assert.equal(manualAsk.json.permissionMode, 'manual');
    const noGrant = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, permissionMode: 'full_admin' });
    assert.equal(noGrant.res.status, 400); assert.equal(noGrant.json.code, 'permission/grant-required');
    const forged = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, permissionMode: 'auto', permissionProfile: 'owner-authorized' });
    assert.equal(forged.res.status, 201); assert.equal(forged.json.approvalRequired, false); assert.equal(forged.json.permissionMode, 'auto'); // auto keeps policy-bounded default; client cannot inject owner-authorized and needs no manual proposal
    const grantResponse = await request(runtime.app, '/api/v1/permissions/grants', 'POST', { projectId: project.id, mode: 'full_admin', scopeType: 'session', scopeId: 'qa-session', ttlSeconds: 3600 });
    assert.equal(grantResponse.res.status, 201); const grant = grantResponse.json; assert.equal(grant.status, 'active'); assert.equal(grant.scopeType, 'session');
    const status = await request(runtime.app, `/api/v1/permissions/status?projectId=${project.id}`); assert.equal(status.res.status, 200); assert.ok(status.json.activeGrants.some((g) => g.id === grant.id)); assert.equal(status.json.modes.find((m) => m.mode === 'full_admin').label, 'Full Admin Access');
    const granted = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, permissionMode: 'full_admin', permissionGrantId: grant.id });
    assert.equal(granted.res.status, 201); assert.equal(granted.json.permissionMode, 'full_admin');
    const grantedAsk = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Full Admin ask binding', mode: 'ask', queueOnly: true, permissionMode: 'full_admin', permissionGrantId: grant.id }); assert.equal(grantedAsk.res.status, 201); assert.equal(grantedAsk.json.permissionMode, 'full_admin');
    const row = runtime.db.prepare('SELECT permission_mode, permission_grant_id, context_json FROM prompt_runs WHERE id = ?').get(granted.json.id);
    assert.equal(row.permission_mode, 'full_admin'); assert.equal(row.permission_grant_id, grant.id); const ctx = JSON.parse(row.context_json); assert.equal(ctx.permissionProfile, 'owner-authorized');
    // Revocation is immediate for subsequent execution submission and status.
    const revoked = await request(runtime.app, `/api/v1/permissions/grants/${grant.id}/revoke`, 'POST', { reason: 'owner test revoke' }); assert.equal(revoked.res.status, 200); assert.equal(revoked.json.status, 'revoked');
    const afterRevoke = await request(runtime.app, '/api/v1/prompts', 'POST', { ...base, permissionMode: 'full_admin', permissionGrantId: grant.id });
    assert.equal(afterRevoke.res.status, 400); assert.equal(afterRevoke.json.code, 'permission/grant-inactive');
    const status2 = await request(runtime.app, `/api/v1/permissions/status?projectId=${project.id}`); assert.equal(status2.json.activeGrants.length, 0);
    const audit = await request(runtime.app, `/api/v1/permissions/audit?projectId=${project.id}`); assert.equal(audit.res.status, 200); assert.ok(audit.json.events.some((e) => e.eventType === 'grant_created')); assert.ok(audit.json.events.some((e) => e.eventType === 'grant_revoked'));
    const foreign = await request(runtime.app, '/api/v1/permissions/grants', 'POST', { projectId: 'missing-project', mode: 'full_admin' }); assert.equal(foreign.res.status, 404);
    const invalid = await request(runtime.app, '/api/v1/permissions/grants', 'POST', { projectId: project.id, scopeType: 'forever' }); assert.equal(invalid.res.status, 400);
  } finally { runtime.db.close(); }
});

test('V6 composer model selector persists requested model and rejects unsupported choices without substitution', async () => {
  const runtime = setup(); try {
    const project = (await request(runtime.app, '/api/v1/projects', 'POST', { workspaceId: runtime.bootstrap.workspaceId, name: 'V6 Model Selection QA', kind: 'greenfield' })).json.project;
    runtime.db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_local','ollama','shall-test-local','qualified')").run();
    runtime.db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_ext','openai','shall-test-external','active')").run();
    const explicit = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Explicit local model check', mode: 'ask', queueOnly: true, modelId: 'm_local' });
    assert.equal(explicit.res.status, 201); assert.equal(explicit.json.requestedModelId, 'm_local');
    const row = runtime.db.prepare('SELECT requested_model_id, capacity_json FROM prompt_runs WHERE id = ?').get(explicit.json.id);
    assert.equal(row.requested_model_id, 'm_local'); const cap = JSON.parse(row.capacity_json); assert.equal(cap.modelId, 'm_local'); assert.equal(cap.identifier, 'shall-test-local'); assert.equal(cap.explicit, true);
    const unsupported = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'External model check', mode: 'ask', queueOnly: true, modelId: 'm_ext' });
    assert.equal(unsupported.res.status, 400); assert.equal(unsupported.json.code, 'model/unsupported'); assert.match(unsupported.json.error, /no automatic substitution/);
    const missing = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Missing model check', mode: 'ask', queueOnly: true, modelId: 'm_missing' });
    assert.equal(missing.res.status, 400); assert.equal(missing.json.code, 'model/not-found');
    const auto = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Automatic model check', mode: 'ask', queueOnly: true });
    assert.equal(auto.res.status, 201); const autoRow = runtime.db.prepare('SELECT requested_model_id, capacity_json FROM prompt_runs WHERE id = ?').get(auto.json.id); assert.equal(autoRow.requested_model_id, null); assert.equal(JSON.parse(autoRow.capacity_json).explicit, undefined);
    const executeExplicit = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Execution model check', mode: 'execute', queueOnly: true, modelId: 'm_local' });
    assert.equal(executeExplicit.res.status, 201); assert.equal(runtime.db.prepare('SELECT requested_model_id FROM prompt_runs WHERE id = ?').get(executeExplicit.json.id).requested_model_id, 'm_local');
  } finally { runtime.db.close(); }
});

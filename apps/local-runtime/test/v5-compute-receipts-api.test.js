import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await app.request(path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 compute claim/receipt HTTP: worker-header auth, claim before receipt, replay identity, no body token, owner read', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Receipts HTTP' } })).body.project;
    const node = await req(app, '/api/v1/compute/nodes', { method: 'POST', body: { name: 'Receipt node', os: 'macOS', arch: 'arm64', cpuCores: 8, memoryGb: 16, localRuntimes: [], installedModels: [], supportedTools: ['tests'], supportedClassifications: ['project_internal'], maxConcurrentLeases: 1 } });
    assert.equal(node.status, 201, JSON.stringify(node.body)); const token = node.body.workerToken; const auth = { 'x-compute-worker-token': token };
    assert.equal((await req(app, `/api/v1/compute/nodes/${node.body.id}/heartbeat`, { method: 'POST', body: { networkHealth: 'online' }, headers: auth })).status, 200);
    const lease = await req(app, '/api/v1/compute/leases', { method: 'POST', body: { nodeId: node.body.id, projectId: project.id, workerId: 'worker-1', taskRef: 'receipt-task', classification: 'project_internal', ttlSeconds: 120 }, headers: auth });
    assert.equal(lease.status, 201, JSON.stringify(lease.body)); const id = lease.body.id;
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/claim`, { method: 'POST', body: { workerId: 'worker-1' } })).status, 401);
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/claim`, { method: 'POST', body: { workerId: 'worker-1', workerToken: token }, headers: auth })).status, 400);
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/receipt`, { method: 'POST', body: { workerId: 'worker-1', outcome: 'succeeded', summary: 'too early' }, headers: auth })).status, 400);
    const claim = await req(app, `/api/v1/compute/leases/${id}/claim`, { method: 'POST', body: { workerId: 'worker-1' }, headers: auth });
    assert.equal(claim.status, 201, JSON.stringify(claim.body)); assert.equal(claim.body.leaseId, id); assert.equal(claim.body.execution.coordinatorExecutes, false);
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/claim`)).body.claim.id, claim.body.id);
    const body = { workerId: 'worker-1', outcome: 'succeeded', summary: 'worker reports completed local test', evidence: ['local test output'], artifactRefs: ['local://artifact'], startedAt: '2026-12-21T17:00:00.000Z', finishedAt: '2026-12-21T17:00:05.000Z' };
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/receipt`, { method: 'POST', body })).status, 401);
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/receipt`, { method: 'POST', body: { ...body, workerToken: token }, headers: auth })).status, 400);
    const receipt = await req(app, `/api/v1/compute/leases/${id}/receipt`, { method: 'POST', body, headers: auth });
    assert.equal(receipt.status, 201, JSON.stringify(receipt.body)); assert.equal(receipt.body.outcome, 'succeeded'); assert.equal(receipt.body.leaseStatusAfter, 'completed'); assert.equal((await req(app, `/api/v1/compute/leases/${id}/receipt`)).body.receipt.id, receipt.body.id);
    assert.equal((await req(app, `/api/v1/compute/leases/${id}/receipt`, { method: 'POST', body: { ...body, summary: 'different report' }, headers: auth })).status, 400);
    const read = await req(app, `/api/v1/compute/leases/${id}/receipt`); assert.equal(read.status, 200); assert.equal(read.body.receipt.id, receipt.body.id);
    const list = await req(app, `/api/v1/compute/receipts?projectId=${project.id}&nodeId=${node.body.id}&outcome=succeeded`); assert.equal(list.status, 200, JSON.stringify(list.body)); assert.equal(list.body.receipts.length, 1); assert.equal(list.body.receipts[0].id, receipt.body.id); assert.equal((await req(app, '/api/v1/compute/receipts?projectId=missing')).status, 404); assert.equal((await req(app, '/api/v1/compute/receipts?limit=0')).status, 400);
    assert.equal((await req(app, '/api/v1/compute/leases/missing/claim')).status, 404);
  } finally { runtime.db.close(); }
});

test('V5 compute receipts UI: read-only claim & receipt modal is wired and states worker-reported limits', () => {
  const ui = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const needle of ["/api/v1/compute/receipts' + projectQuery()", 'Recent worker receipts', 'No worker receipts in this project yet.', 'worker-reported only', 'data-compute-receipt="${esc(l.id)}"', 'if (t.dataset.computeReceipt) { openComputeReceipt(t.dataset.computeReceipt); return; }', 'async function openComputeReceipt(leaseId)', '/claim`), api(`/api/v1/compute/leases/${encodeURIComponent(leaseId)}/receipt`)', 'Worker-reported only: Vanthor records the claim and execution receipt; it does not execute or independently verify the work.', 'Not claimed yet.', 'No worker receipt yet.']) assert.ok(ui.includes(needle), needle);
  const receiptUi = ui.slice(ui.indexOf('async function openComputeReceipt(leaseId)'), ui.indexOf('async function loadCompute()'));
  assert.ok(receiptUi.length > 0 && !receiptUi.includes('workerToken'), 'read-only receipt modal must not embed or collect worker tokens');
});

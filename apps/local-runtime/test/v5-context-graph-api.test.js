import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Context Graph HTTP: index, nodes/edges, manual link, impact, search and project isolation', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Graph HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Build graph impact analysis', mode: 'plan', queueOnly: true } });
    db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('rq1',?,?,'R1','Impact analysis must explain evidence','verified')").run(prompt.body.id, project.id);
    const indexed = await req(app, '/api/v1/context-graph/index', { method: 'POST', body: { projectId: project.id } });
    assert.equal(indexed.status, 200, JSON.stringify(indexed.body)); assert.equal(indexed.body.summary.nodeCount, 2); assert.equal(indexed.body.summary.edgeCount, 1);
    const nodes = (await req(app, `/api/v1/context-graph/nodes?projectId=${project.id}`)).body.nodes;
    assert.equal(nodes.length, 2); assert.ok(nodes.some((n) => n.nodeType === 'requirement'));
    assert.equal((await req(app, `/api/v1/context-graph/nodes?projectId=${other.id}`)).body.nodes.length, 0);
    assert.equal((await req(app, '/api/v1/context-graph/summary?projectId=missing')).status, 404);
    assert.equal((await req(app, `/api/v1/context-graph/edges?projectId=${project.id}`)).body.edges.length, 1);
    const promptNode = nodes.find((n) => n.nodeType === 'prompt'); const reqNode = nodes.find((n) => n.nodeType === 'requirement');
    assert.equal((await req(app, '/api/v1/context-graph/links', { method: 'POST', body: { projectId: project.id, fromNodeId: promptNode.id, toNodeId: reqNode.id, relation: 'approved_by', provenance: 'inferred' } })).status, 400);
    const linked = await req(app, '/api/v1/context-graph/links', { method: 'POST', body: { projectId: project.id, fromNodeId: promptNode.id, toNodeId: reqNode.id, relation: 'approved_by', provenance: 'inferred', evidence: 'Owner approval note', confidence: 0.9 } });
    assert.equal(linked.status, 201, JSON.stringify(linked.body)); assert.equal(linked.body.provenance, 'inferred'); assert.equal(linked.body.evidence, 'Owner approval note');
    assert.equal((await req(app, '/api/v1/context-graph/links', { method: 'POST', body: { projectId: other.id, fromNodeId: promptNode.id, toNodeId: reqNode.id, relation: 'related_to', provenance: 'inferred', evidence: 'x' } })).status, 400);
    const impact = await req(app, `/api/v1/context-graph/impact?projectId=${project.id}&nodeId=${promptNode.id}&depth=1`);
    assert.equal(impact.status, 200); assert.equal(impact.body.affectedNodes.length, 1); assert.equal(impact.body.provenanceSummary.inferred >= 1, true);
    assert.equal((await req(app, `/api/v1/context-graph/impact?projectId=${project.id}&nodeId=${promptNode.id}&depth=9`)).status, 400);
    const search = await req(app, `/api/v1/context-graph/search?projectId=${project.id}&q=Impact`);
    assert.equal(search.status, 200); assert.ok(search.body.nodes.length >= 1);
  } finally { runtime.db.close(); }
});

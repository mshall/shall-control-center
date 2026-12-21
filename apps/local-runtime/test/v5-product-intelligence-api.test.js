import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Product Intelligence HTTP: source evidence, observation review, opportunity decision and isolation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Product Intel HTTP Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Project' } })).body.project;
    const source = await req(app, '/api/v1/product-intelligence/sources', { method: 'POST', body: { projectId: project.id, url: 'https://example.invalid/public-pricing', title: 'Public pricing page', publisher: 'Synthetic Publisher', sourceType: 'pricing_page', publishedAt: '2026-12-19T10:00:00Z', market: 'Egypt', currency: 'USD', reliability: 'medium' } });
    assert.equal(source.status, 201, JSON.stringify(source.body)); const sid = source.body.id;
    assert.equal((await req(app, `/api/v1/product-intelligence/sources?projectId=${other.id}`)).body.sources.length, 0);
    assert.equal((await req(app, '/api/v1/product-intelligence/sources', { method: 'POST', body: { projectId: project.id, url: 'not-a-url' } })).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/sources', { method: 'POST', body: { projectId: project.id, url: 'https://example.invalid/public-pricing' } })).status, 400);
    const obs = await req(app, '/api/v1/product-intelligence/observations', { method: 'POST', body: { sourceId: sid, competitor: 'Synthetic Competitor', category: 'pricing', statement: 'Public pricing is $10/month', evidenceExcerpt: 'Pricing page excerpt', priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month', confidence: 0.6 } });
    assert.equal(obs.status, 201, JSON.stringify(obs.body)); const oid = obs.body.id;
    assert.equal(obs.body.verificationStatus, 'unverified');
    assert.equal((await req(app, `/api/v1/product-intelligence/observations?projectId=${other.id}`)).body.observations.length, 0);
    const reviewed = await req(app, `/api/v1/product-intelligence/observations/${oid}/review`, { method: 'POST', body: { verificationStatus: 'reviewed', reviewedBy: 'owner' } });
    assert.equal(reviewed.status, 200); assert.equal(reviewed.body.verificationStatus, 'reviewed');
    const opp = await req(app, '/api/v1/product-intelligence/opportunities', { method: 'POST', body: { projectId: project.id, observationId: oid, title: 'Review pricing presentation', rationale: 'Synthetic public pricing observation', proposedExperiment: 'Synthetic interview' } });
    assert.equal(opp.status, 201, JSON.stringify(opp.body)); assert.equal(opp.body.status, 'proposed');
    assert.equal((await req(app, `/api/v1/product-intelligence/opportunities/${opp.body.id}/decide`, { method: 'POST', body: { status: 'accepted' } })).status, 400);
    const decided = await req(app, `/api/v1/product-intelligence/opportunities/${opp.body.id}/decide`, { method: 'POST', body: { status: 'accepted', ownerDecision: 'Run a small synthetic validation experiment first' } });
    assert.equal(decided.status, 200); assert.equal(decided.body.status, 'accepted'); assert.match(decided.body.ownerDecision, /synthetic validation/);
    const summary = await req(app, `/api/v1/product-intelligence/summary?projectId=${project.id}`);
    assert.equal(summary.status, 200); assert.equal(summary.body.sources, 1); assert.equal(summary.body.observations, 1); assert.match(summary.body.note, /never become mandatory work/);
    const landscape = await req(app, `/api/v1/product-intelligence/landscape?projectId=${project.id}`);
    assert.equal(landscape.status, 200); assert.equal(landscape.body.competitors['Synthetic Competitor'].length, 1);
    assert.match(landscape.body.note, /missing evidence is not proof of absence/);
    assert.equal((await req(app, `/api/v1/product-intelligence/opportunities?projectId=${other.id}`)).body.opportunities.length, 0);
    assert.equal((await req(app, `/api/v1/product-intelligence/summary?projectId=${other.id}`)).status, 200);
  } finally { runtime.db.close(); }
});

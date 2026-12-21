import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Commercial Readiness HTTP: templates, edition, plan, entitlement checks, overrides and events', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const templates = await req(app, '/api/v1/commercial/templates');
    assert.equal(templates.status, 200); assert.equal(templates.body.templates.length, 5);
    const noPlan = await req(app, '/api/v1/commercial/plan'); assert.equal(noPlan.body.plan, null);
    const checkNone = await req(app, '/api/v1/commercial/check?featureKey=missions');
    assert.equal(checkNone.body.allowed, false); assert.equal(checkNone.body.reason, 'no plan assigned');
    const created = await req(app, '/api/v1/commercial/editions', { method: 'POST', body: { key: 'founder-synthetic', name: 'Founder Synthetic', description: 'Synthetic edition', licenseModel: 'subscription', seatLimit: 1, includedFeatures: ['adaptive_workspace','missions'] } });
    assert.equal(created.status, 201, JSON.stringify(created.body)); const eid = created.body.id;
    assert.equal((await req(app, '/api/v1/commercial/editions', { method: 'POST', body: { key: 'bad', name: 'Bad', includedFeatures: ['made_up'] } })).status, 400);
    assert.equal((await req(app, '/api/v1/commercial/editions', { method: 'POST', body: { key: 'founder-synthetic', name: 'Dup' } })).status, 400);
    const assigned = await req(app, '/api/v1/commercial/plan', { method: 'POST', body: { editionId: eid, note: 'Synthetic assignment' } });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body)); assert.equal(assigned.body.editionKey, 'founder-synthetic');
    assert.equal((await req(app, '/api/v1/commercial/check?featureKey=missions')).body.allowed, true);
    assert.equal((await req(app, '/api/v1/commercial/check?featureKey=compute_network')).body.allowed, false);
    const override = await req(app, '/api/v1/commercial/overrides', { method: 'POST', body: { featureKey: 'compute_network', enabled: true, limitValue: 2, source: 'contract' } });
    assert.equal(override.status, 200); assert.equal(override.body.allowed, true); assert.equal(override.body.limitValue, 2);
    assert.equal((await req(app, '/api/v1/commercial/check?featureKey=compute_network')).body.source, 'contract');
    const cleared = await req(app, '/api/v1/commercial/overrides/clear', { method: 'POST', body: { featureKey: 'compute_network' } });
    assert.equal(cleared.body.allowed, false);
    assert.equal((await req(app, '/api/v1/commercial/overrides', { method: 'POST', body: { featureKey: 'made_up', enabled: true } })).status, 400);
    const overview = await req(app, '/api/v1/commercial/overview');
    assert.equal(overview.status, 200); assert.equal(overview.body.editions, 1); assert.equal(overview.body.features.length, 22); assert.match(overview.body.note, /Entitlement bookkeeping only/);
    const events = await req(app, '/api/v1/commercial/events');
    assert.equal(events.body.events.length, 4); assert.equal(events.body.events[0].type, 'edition_created');
  } finally { runtime.db.close(); }
});

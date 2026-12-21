import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { CommercialReadinessService, COMMERCIAL_FEATURES, EDITION_TEMPLATES } from '../src/index.js';

function setup() { const db = openStore(':memory:'); migrate(db); db.exec("INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal'), ('t2','other','Other');"); return db; }

test('commercial editions and plans validate tenant-owned configuration and entitlement defaults', () => {
  const svc = new CommercialReadinessService(setup());
  assert.equal(svc.templateList().length, EDITION_TEMPLATES.length); assert.equal(EDITION_TEMPLATES.find((t) => t.key === 'team').seatLimit, 10);
  const e = svc.createEdition({ tenantId: 't1', key: 'founder-synthetic', name: 'Founder Synthetic', description: 'Synthetic edition', licenseModel: 'subscription', seatLimit: 1, includedFeatures: ['adaptive_workspace','missions','design_studio'] });
  assert.equal(e.tenantId, 't1'); assert.equal(e.seatLimit, 1); assert.deepEqual(e.includedFeatures, ['adaptive_workspace','missions','design_studio']);
  assert.throws(() => svc.createEdition({ tenantId: 't1', key: 'founder-synthetic', name: 'Duplicate' }), /key already exists/);
  assert.throws(() => svc.createEdition({ tenantId: 't1', key: 'Bad Key', name: 'Bad' }), /edition key/);
  assert.throws(() => svc.createEdition({ tenantId: 't1', key: 'bad-license', name: 'Bad', licenseModel: 'bad' }), /invalid license model/);
  assert.throws(() => svc.createEdition({ tenantId: 't1', key: 'bad-seats', name: 'Bad', seatLimit: 0 }), /seatLimit/);
  assert.throws(() => svc.createEdition({ tenantId: 't1', key: 'bad-feature', name: 'Bad', includedFeatures: ['made_up'] }), /known feature keys/);
  assert.equal(svc.listEditions({ tenantId: 't2' }).length, 0);
  assert.throws(() => svc.assignPlan({ tenantId: 't2', editionId: e.id }), /edition not found/);
  assert.equal(svc.getPlanFeature('t2', 'adaptive_workspace').allowed, false);
  assert.equal(svc.getPlanFeature('t2', 'adaptive_workspace').reason, 'no plan assigned');
  const plan = svc.assignPlan({ tenantId: 't1', editionId: e.id, note: 'Synthetic assignment' }); assert.equal(plan.editionKey, 'founder-synthetic');
  assert.equal(svc.getPlanFeature('t1', 'adaptive_workspace').allowed, true);
  assert.equal(svc.getPlanFeature('t1', 'compute_network').allowed, false);
  const enabled = svc.setOverride({ tenantId: 't1', featureKey: 'compute_network', enabled: true, limitValue: 2, source: 'contract' });
  assert.equal(enabled.allowed, true); assert.equal(enabled.limitValue, 2); assert.equal(enabled.source, 'contract');
  const disabled = svc.setOverride({ tenantId: 't1', featureKey: 'adaptive_workspace', enabled: false });
  assert.equal(disabled.allowed, false);
  assert.equal(svc.clearOverride({ tenantId: 't1', featureKey: 'adaptive_workspace' }).allowed, true);
  assert.throws(() => svc.setOverride({ tenantId: 't1', featureKey: 'made_up', enabled: true }), /unknown feature key/);
  assert.throws(() => svc.setOverride({ tenantId: 't1', featureKey: 'missions', enabled: 'yes' }), /boolean/);
  assert.throws(() => svc.setOverride({ tenantId: 't1', featureKey: 'missions', enabled: true, limitValue: -1 }), /limitValue/);
  const overview = svc.overview({ tenantId: 't1' });
  assert.equal(overview.features.length, COMMERCIAL_FEATURES.length); assert.equal(overview.overrides.length, 1);
  assert.match(overview.note, /no payment\/invoice\/tax processing/);
});

test('commercial override expiry and append-only events behave honestly', () => {
  const db = setup(); const svc = new CommercialReadinessService(db);
  const e = svc.createEdition({ tenantId: 't1', key: 'personal-synthetic', name: 'Personal Synthetic', licenseModel: 'free', seatLimit: 1, includedFeatures: ['missions'] });
  svc.assignPlan({ tenantId: 't1', editionId: e.id });
  assert.equal(svc.setOverride({ tenantId: 't1', featureKey: 'missions', enabled: false, expiresAt: '2020-01-01T00:00:00Z' }).allowed, true);
  const events = svc.listEvents({ tenantId: 't1' });
  assert.deepEqual(events.map((ev) => ev.type), ['edition_created','plan_assigned','override_set']);
  assert.throws(() => db.prepare('UPDATE commercial_events SET actor = ? WHERE id = ?').run('tampered', events[0].id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM commercial_events WHERE id = ?').run(events[0].id), /append-only/);
  assert.equal(svc.getPlanFeature('t1', 'missions').editionKey, 'personal-synthetic');
  assert.throws(() => svc.setOverride({ tenantId: 't1', featureKey: 'missions', enabled: true, expiresAt: 'not-a-date' }), /expiresAt must be an ISO timestamp/);
  assert.throws(() => svc.createEdition({ tenantId: 'missing', key: 'x', name: 'X' }), /tenant not found/);
});

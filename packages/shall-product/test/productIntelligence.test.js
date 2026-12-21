import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ProductIntelligenceService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Product intel project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const source = (projectId = 'p1') => ({ projectId, url: 'https://example.invalid/public-pricing', title: 'Public pricing page', publisher: 'Synthetic Publisher', sourceType: 'pricing_page', retrievedAt: '2026-12-20T10:00:00.000Z', publishedAt: '2026-12-19T10:00:00.000Z', market: 'Egypt', currency: 'USD', reliability: 'medium' });

test('product intelligence sources require URLs/dates and observations preserve source evidence and verification state', () => {
  const svc = new ProductIntelligenceService(setup());
  const s = svc.addSource(source());
  assert.equal(s.url, 'https://example.invalid/public-pricing'); assert.equal(s.market, 'Egypt'); assert.equal(s.reliability, 'medium');
  assert.throws(() => svc.addSource(source()), /already recorded/);
  assert.throws(() => svc.addSource({ ...source(), url: 'not-a-url' }), /http\(s\) URL/);
  assert.throws(() => svc.addSource({ ...source(), url: 'ftp://example.invalid/x', projectId: 'p2' }), /http\(s\) URL/);
  assert.throws(() => svc.addSource({ ...source(), sourceType: 'made_up', projectId: 'p2' }), /invalid source type/);
  const obs = svc.addObservation({ sourceId: s.id, competitor: 'Synthetic Competitor', category: 'pricing', statement: 'Public pricing is $10/month', evidenceExcerpt: 'Public pricing page excerpt', priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month', confidence: 0.6 });
  assert.equal(obs.verificationStatus, 'unverified'); assert.equal(obs.priceAmount, 10); assert.equal(obs.priceCurrency, 'USD'); assert.equal(obs.market, 'Egypt');
  assert.throws(() => svc.addObservation({ sourceId: s.id, category: 'pricing', statement: 'No currency', priceAmount: 10 }), /priceCurrency is required/);
  assert.throws(() => svc.addObservation({ sourceId: s.id, category: 'bad', statement: 'x' }), /invalid observation category/);
  assert.throws(() => svc.addObservation({ sourceId: s.id, category: 'feature', statement: 'x', confidence: 2 }), /confidence/);
  assert.throws(() => svc.addObservation({ sourceId: s.id, projectId: 'p2', category: 'feature', statement: 'x' }), /explicit project/);
  const reviewed = svc.reviewObservation(obs.id, { verificationStatus: 'reviewed', reviewedBy: 'owner' });
  assert.equal(reviewed.verificationStatus, 'reviewed'); assert.equal(reviewed.reviewedBy, 'owner'); assert.ok(reviewed.reviewedAt);
  assert.equal(svc.listObservations({ projectId: 'p1', verificationStatus: 'reviewed' }).length, 1);
  assert.equal(svc.listObservations({ projectId: 'p2' }).length, 0);
});

test('product opportunities stay reviewable and never become mandatory work automatically', () => {
  const svc = new ProductIntelligenceService(setup());
  const s = svc.addSource(source());
  const obs = svc.addObservation({ sourceId: s.id, competitor: 'Synthetic Competitor', category: 'complaint', statement: 'Synthetic public complaint', evidenceExcerpt: 'Public review excerpt', confidence: 0.5 });
  const opp = svc.createOpportunity({ projectId: 'p1', observationId: obs.id, title: 'Improve onboarding clarity', rationale: 'Synthetic public complaints mention unclear onboarding', proposedExperiment: 'Five synthetic walkthrough observations' });
  assert.equal(opp.status, 'proposed'); assert.equal(opp.observationId, obs.id);
  assert.equal(svc.listOpportunities({ projectId: 'p1' }).length, 1); assert.equal(svc.listOpportunities({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.createOpportunity({ projectId: 'p2', observationId: obs.id, title: 'Bad project', rationale: 'x' }), /observation not found/);
  assert.throws(() => svc.decideOpportunity(opp.id, { status: 'accepted' }), /ownerDecision/);
  assert.throws(() => svc.decideOpportunity(opp.id, { status: 'made_up' }), /invalid opportunity status/);
  const accepted = svc.decideOpportunity(opp.id, { status: 'accepted', ownerDecision: 'Worth a small synthetic validation experiment only', decidedBy: 'owner' });
  assert.equal(accepted.status, 'accepted'); assert.equal(accepted.ownerDecision, 'Worth a small synthetic validation experiment only'); assert.ok(accepted.decidedAt);
  assert.match(svc.summary({ projectId: 'p1' }).note, /never become mandatory work/);
  const landscape = svc.landscape({ projectId: 'p1' });
  assert.equal(landscape.sources.length, 1); assert.equal(landscape.sources[0].observationCount, 1);
  assert.equal(landscape.competitors['Synthetic Competitor'].length, 1);
  assert.match(landscape.note, /missing evidence is not proof of absence/);
  const sum = svc.summary({ projectId: 'p1' });
  assert.equal(sum.sources, 1); assert.equal(sum.observations, 1); assert.equal(sum.byOpportunityStatus.accepted, 1);
  assert.throws(() => svc.summary({ projectId: 'missing' }), /project not found/);
});

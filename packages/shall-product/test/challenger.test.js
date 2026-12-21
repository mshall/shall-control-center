import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ChallengerService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Challenge project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}

test('challenger records structured assumptions, contradictions, failure scenarios and validation experiments', () => {
  const svc = new ChallengerService(setup());
  const r = svc.create({ projectId: 'p1', title: 'Challenge launch readiness', decision: 'Launch in Egypt next month with the current subscription pricing.', context: 'Synthetic business proposal' });
  assert.equal(r.status, 'draft'); assert.equal(r.independent, false); assert.equal(r.points.length, 0);
  svc.addPoint(r.id, { type: 'assumption', statement: 'At least 100 clinics will pay monthly', factClass: 'opinion', confidence: 0.4 });
  assert.throws(() => svc.addPoint(r.id, { type: 'assumption', statement: 'Bad fact class', factClass: 'assumption' }), /fact, estimate, opinion or unknown/);
  assert.throws(() => svc.addPoint(r.id, { type: 'made_up', statement: 'x' }), /invalid challenge point type/);
  const r2 = svc.addPoint(r.id, { type: 'contradictory_evidence', statement: 'Three pilots did not convert to paid', factClass: 'opinion', evidence: 'Pilot notes', confidence: 0.6 });
  assert.equal(r2.typeCounts.assumption, 1); assert.equal(r2.typeCounts.contradictory_evidence, 1);
  svc.addPoint(r.id, { type: 'missing_information', statement: 'No evidence of regulatory approval timeline', factClass: 'unknown' });
  svc.addPoint(r.id, { type: 'failure_scenario', statement: 'Payment provider onboarding takes longer than launch window', factClass: 'unknown', confidence: 0.5 });
  svc.addPoint(r.id, { type: 'validation_experiment', statement: 'Run 5 synthetic onboarding tests and collect timing evidence', factClass: 'fact' });
  const full = svc.get(r.id);
  assert.equal(full.points.length, 5); assert.equal(full.points.find((p) => p.type === 'contradictory_evidence').factClass, 'opinion');
  assert.throws(() => svc.addPoint(r.id, { type: 'benefit', statement: 'Confidence too high', confidence: 2 }), /confidence/);
});

test('independent review and owner decision gates, immutability after decision, summary', () => {
  const svc = new ChallengerService(setup());
  const r = svc.create({ projectId: 'p1', title: 'Challenge architecture', decision: 'Adopt synthetic architecture' });
  svc.addPoint(r.id, { type: 'reversibility', statement: 'Migration has a rollback plan', factClass: 'fact' });
  assert.throws(() => svc.submit(r.id), /reviewer/);
  assert.throws(() => svc.submit(r.id, { reviewer: 'owner', independenceStatement: 'Owner claims independence' }), /must differ/);
  const submitted = svc.submit(r.id, { reviewer: 'independent-reviewer', independenceStatement: 'I have no authoring role in this proposal.' });
  assert.equal(submitted.status, 'review'); assert.equal(submitted.independent, true); assert.equal(submitted.reviewer, 'independent-reviewer');
  assert.throws(() => svc.submit(r.id, { reviewer: 'other', independenceStatement: 'x' }), /only draft reviews/);
  assert.throws(() => svc.decide(r.id, { outcome: 'maybe' }), /outcome/);
  const decided = svc.decide(r.id, { outcome: 'revise', decidedBy: 'owner', conditions: 'Validate pricing with 5 clinics before launch' });
  assert.equal(decided.status, 'decided'); assert.equal(decided.outcome, 'revise'); assert.equal(decided.decisionConditions, 'Validate pricing with 5 clinics before launch');
  assert.throws(() => svc.addPoint(r.id, { type: 'recommendation', statement: 'Late point' }), /decided reviews cannot be edited/);
  assert.throws(() => svc.update(r.id, { title: 'Late edit' }), /decided reviews cannot be edited/);
  assert.equal(svc.list({ projectId: 'p1' }).length, 1); assert.equal(svc.list({ projectId: 'p2' }).length, 0);
  const summary = svc.summary({ projectId: 'p1' });
  assert.equal(summary.totalReviews, 1); assert.equal(summary.byOutcome.revise, 1); assert.equal(summary.totalPoints, 1);
});

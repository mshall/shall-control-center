import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { SpecService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Spec project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const reqs = [
  { key: 'R1', wording: 'Monthly and yearly subscriptions', classification: 'owner_requested', section: 'functionalRequirements' },
  { key: 'R2', wording: 'Use Stripe-like provider adapter', classification: 'derived_technical_dependency' },
  { key: 'R3', wording: 'Add annual discount badge', classification: 'suggested_improvement' },
  { key: 'R4', wording: 'Assume Egypt market first', classification: 'assumption' },
  { key: 'R5', wording: 'Decide whether to support invoices now', classification: 'unresolved_decision' },
  { key: 'R6', wording: 'Enterprise SSO out of initial scope', classification: 'out_of_scope' },
];
const idea = { projectId: 'p1', title: 'Provider subscriptions', idea: 'I want monthly and yearly subscriptions for healthcare providers.', sections: { objective: 'Subscription billing', businessJustification: 'Recurring revenue', functionalRequirements: 'Monthly/yearly billing', acceptanceCriteria: ['Monthly and yearly subscriptions verified'] }, requirements: reqs };

test('smart specs preserve classification, versions and review workflow gates', () => {
  const svc = new SpecService(setup());
  const s = svc.create(idea);
  assert.equal(s.status, 'DRAFT'); assert.equal(s.version, 1); assert.equal(s.versions.length, 1);
  assert.equal(s.classificationCounts.owner_requested, 1); assert.equal(s.classificationCounts.unresolved_decision, 1); assert.equal(s.classificationCounts.out_of_scope, 1);
  assert.throws(() => svc.transition(s.id, { to: 'APPROVE' }), /invalid spec transition/);
  let current = svc.transition(s.id, { to: 'REVIEW' });
  assert.equal(current.status, 'REVIEW'); assert.equal(current.version, 2);
  assert.throws(() => svc.transition(s.id, { to: 'APPROVE' }), /unresolved_decision/);
  current = svc.update(s.id, { requirements: reqs.filter((r) => r.key !== 'R5') });
  assert.equal(current.version, 3); assert.equal(current.classificationCounts.unresolved_decision, 0);
  assert.throws(() => svc.transition(s.id, { to: 'APPROVE', actor: 'agent' }), /requires the owner/);
  current = svc.transition(s.id, { to: 'APPROVE', actor: 'owner', evidence: 'Approved synthetic spec' });
  assert.equal(current.status, 'APPROVE'); assert.equal(current.approvedBy, 'owner');
  assert.throws(() => svc.update(s.id, { title: 'Silent change' }), /approved or later/);
  current = svc.transition(s.id, { to: 'PLAN' }); assert.equal(current.status, 'PLAN');
  current = svc.transition(s.id, { to: 'EXECUTE' }); assert.equal(current.status, 'EXECUTE');
  assert.throws(() => svc.transition(s.id, { to: 'VERIFY' }), /VERIFY requires evidence/);
  current = svc.transition(s.id, { to: 'VERIFY', evidence: 'Synthetic verification evidence' });
  assert.equal(current.status, 'VERIFY'); assert.equal(current.evidence, 'Synthetic verification evidence');
  assert.ok(current.versions.length >= 6);
  assert.throws(() => svc.create({ ...idea, requirements: [{ wording: 'No classification' }] }), /classification is required/);
  assert.throws(() => svc.create({ ...idea, sections: { madeUp: 'x' } }), /unknown specification section/);
  assert.throws(() => svc.create({ ...idea, requirements: [{ key: 'R1', wording: 'a', classification: 'owner_requested' }, { key: 'R1', wording: 'b', classification: 'owner_requested' }] }), /duplicate requirement key/);
});

test('approved spec converts only owner_requested scope into a mission and versions stay immutable', () => {
  const db = setup(); const svc = new SpecService(db);
  const s = svc.create(idea);
  assert.throws(() => svc.createMission(s.id), /requires an approved specification/);
  svc.transition(s.id, { to: 'REVIEW' });
  svc.update(s.id, { requirements: reqs.filter((r) => r.key !== 'R5') });
  svc.transition(s.id, { to: 'APPROVE', actor: 'owner' });
  const result = svc.createMission(s.id, { actor: 'owner' });
  assert.ok(result.mission.id); assert.equal(result.spec.missionId, result.mission.id);
  assert.equal(result.mission.missionStatus, 'draft'); assert.equal(result.mission.autonomyLevel, 'L1');
  assert.match(result.mission.scope, /Monthly and yearly subscriptions/);
  assert.doesNotMatch(result.mission.scope, /Add annual discount badge|Assume Egypt market first|Enterprise SSO/);
  assert.match(result.mission.exclusions, /Enterprise SSO out of initial scope/);
  assert.deepEqual(result.mission.successCriteria, ['Monthly and yearly subscriptions verified']);
  assert.deepEqual(result.mission.dependencies, ['Use Stripe-like provider adapter']);
  assert.deepEqual(result.mission.resourceLimits, { maxSpendUsd: 0 });
  assert.throws(() => svc.createMission(s.id), /already linked/);
  const entry = svc.versions(s.id)[0];
  assert.throws(() => db.prepare('UPDATE spec_versions SET title = ? WHERE id = ?').run('tampered', entry.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM spec_versions WHERE id = ?').run(entry.id), /append-only/);
  assert.equal(svc.list({ projectId: 'p2' }).length, 0);
  assert.equal(svc.list({ projectId: 'p1' }).length, 1);
});


test('spec Markdown export includes title, classifications, sections, evidence and honest boundary', () => {
  const db = setup(); const svc = new SpecService(db); const sp = svc.create({ projectId: 'p1', title: 'Subscription Billing Export', idea: 'Monthly and yearly plans for providers.', sections: { objective: 'Recurring billing', acceptanceCriteria: ['Plans change without losing data', 'Invoices are immutable'] }, requirements: [{ key: 'R1', wording: 'Monthly and yearly subscriptions', classification: 'owner_requested' }, { key: 'R2', wording: 'Suggested annual discount', classification: 'suggested_improvement' }] });
  const md = svc.exportMarkdown(sp.id); assert.match(md, /^# Subscription Billing Export/m); assert.match(md, /- Status: DRAFT/); assert.match(md, /## Classified requirements/); assert.match(md, /\*\*R1\*\* \[owner_requested\]: Monthly and yearly subscriptions/); assert.match(md, /\*\*R2\*\* \[suggested_improvement\]: Suggested annual discount/); assert.match(md, /### Acceptance Criteria/); assert.match(md, /- Plans change without losing data/); assert.match(md, /### Objective/); assert.match(md, /- owner_requested: 1/); assert.match(md, /not a PDF\/print layout or a claim that the specification is implemented/); assert.match(md, new RegExp(`specification ${sp.id} v1`)); assert.throws(() => svc.exportMarkdown('missing-spec'), /spec not found/);
  assert.match(md, /\n## Sections\n/);
});

test('spec APPROVE accepts only a valid principal approval context for the row project and matching actor', () => {
  const db = setup(); const svc = new SpecService(db);
  const s = svc.create(idea);
  svc.transition(s.id, { to: 'REVIEW' });
  svc.update(s.id, { requirements: reqs.filter((r) => r.key !== 'R5') });
  const userId = 'u1';
  const approval = { allowed: true, action: 'approve', projectId: 'p1', userId, accountId: 'a1' };
  for (const bad of [
    null, true, [], {}, { ...approval, allowed: false }, { ...approval, action: 'write' },
    { ...approval, projectId: 'p2' }, { ...approval, userId: 'someone-else' },
    { ...approval, userId: '' }, { ...approval, accountId: '' },
  ]) {
    assert.throws(() => svc.transition(s.id, { to: 'APPROVE', actor: userId, approval: bad }), /requires the owner/);
  }
  assert.equal(svc.get(s.id).status, 'REVIEW');
  const approved = svc.transition(s.id, { to: 'APPROVE', actor: userId, approval });
  assert.equal(approved.status, 'APPROVE');
  assert.equal(approved.approvedBy, userId);
  assert.equal(approved.versions.at(-1).changedBy, userId);
  assert.ok(approved.approvedAt);
});

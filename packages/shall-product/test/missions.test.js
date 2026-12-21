import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { MissionService, ObjectiveService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const baseMission = () => ({
  projectId: 'p1', title: 'Commercial launch readiness', businessJustification: 'Synthetic objective',
  scope: 'Authorized product and tests', exclusions: 'Production operations and unrelated projects',
  successCriteria: ['Independent verification complete'], baseline: 'Prototype only', currentState: 'In progress',
  targetState: 'Launch criteria verified', autonomyLevel: 'L2', workforce: ['independent-reviewer'],
  authorizedWorkspaces: ['w1'], authorizedRepositories: ['synthetic-repo'], riskAppetite: 'low',
  verificationPolicy: 'Independent verification required', stopConditions: 'Owner denies further scope; spend > $0',
  escalationPolicy: 'Ask owner before production actions', resourceLimits: { maxCorrectionCycles: 2, maxSpendUsd: 0 },
  budget: '$0 additional', deadline: '2026-12-31',
});

test('mission create stores bounded fields and creation history over the objective register', () => {
  const db = setup(); const svc = new MissionService(db);
  const m = svc.create(baseMission());
  assert.equal(m.missionStatus, 'draft'); assert.equal(m.autonomyLevel, 'L2'); assert.deepEqual(m.workforce, ['independent-reviewer']);
  assert.deepEqual(m.resourceLimits, { maxCorrectionCycles: 2, maxSpendUsd: 0 });
  assert.equal(m.exclusions, 'Production operations and unrelated projects');
  assert.equal(m.history.length, 1); assert.equal(m.history[0].type, 'created');
  assert.throws(() => svc.create({ ...baseMission(), autonomyLevel: 'L9' }), /autonomyLevel/);
  assert.throws(() => svc.create({ ...baseMission(), resourceLimits: [] }), /JSON object/);
});

test('mission lifecycle validates transitions and evidence gates', () => {
  const svc = new MissionService(setup());
  const m = svc.create(baseMission());
  assert.throws(() => svc.transition(m.id, { to: 'active' }), /invalid mission transition draft → active/);
  for (const to of ['assessing','planning','ready','active','monitoring','reviewing']) svc.transition(m.id, { to });
  assert.equal(svc.get(m.id).missionStatus, 'reviewing');
  assert.throws(() => svc.transition(m.id, { to: 'verified' }), /verified requires evidence/);
  assert.equal(svc.transition(m.id, { to: 'verified', evidence: 'Independent verification evidence accepted' }).missionStatus, 'verified');
  assert.throws(() => svc.transition(m.id, { to: 'completed' }), /completed requires evidence/);
  assert.equal(svc.transition(m.id, { to: 'completed', evidence: 'All launch criteria evidence verified' }).missionStatus, 'completed');
  assert.equal(svc.get(m.id).status, 'completed');
  assert.throws(() => svc.update(m.id, { title: 'Silent change after completion' }), /history immutable/);
  const b = svc.create(baseMission()); svc.transition(b.id, { to: 'assessing' });
  assert.throws(() => svc.transition(b.id, { to: 'blocked' }), /requires a reason/);
  assert.equal(svc.transition(b.id, { to: 'blocked', note: 'Waiting on synthetic dependency' }).missionStatus, 'blocked');
});

test('mission updates and replanning preserve previous and new scope in history', () => {
  const db = setup(); const svc = new MissionService(db);
  const m = svc.create(baseMission());
  const updated = svc.update(m.id, { scope: 'Authorized product, tests and documentation' });
  assert.equal(updated.scope, 'Authorized product, tests and documentation');
  assert.ok(updated.history.some((e) => e.type === 'scope_changed' && e.detail.before.scope === 'Authorized product and tests'));
  const replanned = svc.replan(m.id, { reason: 'Owner approved new launch acceptance criterion', changes: { successCriteria: ['Independent verification complete', 'Arabic RTL verified'], targetState: 'Launch criteria plus RTL verified' } });
  assert.deepEqual(replanned.successCriteria, ['Independent verification complete', 'Arabic RTL verified']);
  const replan = replanned.history.find((e) => e.type === 'replanned');
  assert.ok(replan); assert.deepEqual(replan.detail.before.successCriteria, ['Independent verification complete']);
  assert.deepEqual(replan.detail.after.successCriteria, ['Independent verification complete', 'Arabic RTL verified']);
  assert.throws(() => svc.replan(m.id, { reason: '', changes: { scope: 'x' } }), /reason/);
  assert.throws(() => svc.update(m.id, { status: 'active' }), /transition or replan/);
});

test('mission history is append-only at storage level and existing objectives are missions', () => {
  const db = setup(); const svc = new MissionService(db); const objectives = new ObjectiveService(db);
  const legacy = objectives.create({ projectId: 'p1', title: 'Existing V4 objective', successCriteria: ['Must be verified'] });
  const asMission = svc.get(legacy.id);
  assert.equal(asMission.missionStatus, 'draft'); assert.equal(asMission.autonomyLevel, 'L1');
  objectives.update(legacy.id, { status: 'active' });
  assert.equal(svc.get(legacy.id).missionStatus, 'active');
  const m = svc.create(baseMission());
  const e = svc.history(m.id)[0];
  assert.throws(() => db.prepare("UPDATE mission_events SET summary = 'tampered' WHERE id = ?").run(e.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM mission_events WHERE id = ?').run(e.id), /append-only/);
  assert.equal(svc.list({ projectId: 'p1' }).length, 2);
  assert.equal(svc.list({ projectId: 'p2' }).length, 0);
  assert.equal(svc.get('missing'), null);
});

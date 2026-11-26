import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkflowService, STAGES, definitionOfDone } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, acceptance_json) VALUES ('wi1','p1','task','Task 1','[\"it works\"]')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi2','p1','task','Task 2')").run();
  return new WorkflowService(db);
}

test('stages match the canonical store CHECK list', () => {
  assert.ok(STAGES.includes('waiting_for_authorized_execution_capacity'));
  assert.ok(STAGES.includes('post_deployment_verification'));
});

test('evidence is mandatory for completion-claiming stages', () => {
  const svc = setup();
  assert.throws(() => svc.transition('wi1', { to: 'done' }), /requires evidence/);
  assert.throws(() => svc.transition('wi1', { to: 'code_review' }), /requires evidence/);
  const r = svc.transition('wi1', { to: 'in_progress' });
  assert.equal(r.changed, true);
  assert.throws(() => svc.transition('wi1', { to: 'done' }), /requires evidence/);
  const done = svc.transition('wi1', { to: 'code_review', evidence: 'PR #12 review notes' });
  assert.equal(done.from, 'in_progress');
  assert.equal(svc.get('wi1').stage, 'code_review');
});

test('no silent forward shortcuts beyond two stages without evidence', () => {
  const svc = setup();
  assert.throws(() => svc.transition('wi2', { to: 'uat' }), /requires evidence/);
  assert.ok(svc.transition('wi2', { to: 'to_do' }).changed);
  assert.ok(svc.transition('wi2', { to: 'in_progress' }).changed);
});

test('terminal stages require reopen; history is fully audited', () => {
  const svc = setup();
  svc.transition('wi1', { to: 'in_progress' });
  svc.transition('wi1', { to: 'code_review', evidence: 'pr link' });
  svc.transition('wi1', { to: 'testing', evidence: 'npm test green' });
  svc.transition('wi1', { to: 'done', evidence: 'merged + verified' });
  assert.throws(() => svc.transition('wi1', { to: 'backlog' }), /reopen/);
  svc.transition('wi1', { to: 'reopened' });
  assert.equal(svc.get('wi1').stage, 'reopened');
  const hist = svc.history('wi1');
  assert.equal(hist.length, 5);
  assert.equal(hist[0].from_stage, 'backlog');
  assert.equal(hist[3].to_stage, 'done');
});

test('board and waiting views reflect real store state', () => {
  const svc = setup();
  svc.transition('wi1', { to: 'in_progress' });
  svc.transition('wi2', { to: 'waiting_for_dependency' });
  const board = svc.board('p1');
  assert.deepEqual(board, [{ stage: 'in_progress', count: 1 }, { stage: 'waiting_for_dependency', count: 1 }]);
  assert.equal(svc.waiting('p1').length, 1);
  assert.equal(svc.waiting('p1')[0].id, 'wi2');
});

test('definition of done gates completion; owner override is audited', async () => {
  const { definitionOfDone } = await import('../src/index.js');
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('w9','p1','feature','No acceptance')").run();
  db.prepare("INSERT INTO work_items (id, project_id, parent_id, kind, title) VALUES ('w9c','p1','w9','task','Child')").run();
  const svc = new WorkflowService(db);
  // wi without review/testing/acceptance/children-done → refused with specifics
  assert.throws(() => svc.transition('w9', { to: 'done', evidence: 'x' }), /Definition of Done not met/);
  const dod = definitionOfDone(db, 'w9');
  assert.equal(dod.complete, false);
  assert.ok(dod.items.filter((i) => !i.met).length >= 3);
  // owner override passes and is audit-logged
  svc.transition('w9', { to: 'done', evidence: 'x', dodOverride: { by: 'owner', reason: 'hotfix accepted verbally' } });
  const audit = db.prepare("SELECT payload_json FROM audit_events WHERE action = 'flow.dod_override'").get();
  assert.ok(audit.payload_json.includes('hotfix accepted verbally'));
});

test('maker-checker: implementer cannot be the sole approver (§11)', () => {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, acceptance_json) VALUES ('w10','p1','feature','X','[\"c1\"]')").run();
  db.prepare("INSERT INTO stage_transitions (id, work_item_id, from_stage, to_stage, actor) VALUES ('st1','w10','testing','code_review','a'),('st2','w10','code_review','testing','a')").run();
  db.prepare("INSERT INTO departments (id, slug, name) VALUES ('d1','engineering','Engineering')").run();
  db.prepare("INSERT INTO agent_roles (id, department_id, slug, name) VALUES ('role_impl','d1','impl','Impl'),('role_reviewer','d1','rev','Rev')").run();
  const ev = (id, type, roleId) => db.prepare("INSERT INTO agent_events (id, type, correlation_id, work_item_id, actor_role_id) VALUES (?,?,?,?,?)").run(id, type, id, 'w10', roleId);
  // implementer finished; self-approval does not count
  ev('e1', 'IMPLEMENTATION_COMPLETED', 'role_impl');
  ev('e2', 'REVIEW_APPROVED', 'role_impl');
  let dod = definitionOfDone(db, 'w10');
  const indep = () => dod.items.find((i) => i.id === 'independence');
  assert.equal(indep().met, false);
  assert.equal(dod.complete, false);
  // a different role approves → independence satisfied
  ev('e3', 'REVIEW_APPROVED', 'role_reviewer');
  dod = definitionOfDone(db, 'w10');
  assert.equal(indep().met, true);
  assert.equal(dod.complete, true);
});

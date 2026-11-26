import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkflowService, STAGES } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi1','p1','task','Task 1')").run();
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

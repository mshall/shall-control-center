import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkforceService } from '@shall/shall-workforce';
import { selectRoleForTask } from '../src/roleSelection.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.y','Owner','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o2','t1','Other Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Project','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, description) VALUES ('wi_front','p1','task','Polish RTL UI','Fix React CSS layout for Arabic RTL accessibility')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, description) VALUES ('wi_sec','p1','task','Fix auth vulnerability','Review OWASP threat and patch secret handling')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, description) VALUES ('wi_plain','p1','task','Improve endpoint','Adjust an API handler')").run();
  db.prepare("INSERT INTO agent_definitions (id, org_id, name, role) VALUES ('ag_test','o1','QA Agent','tester')").run();
  db.prepare("INSERT INTO agent_definitions (id, org_id, name, role) VALUES ('ag_other','o2','Foreign QA','tester')").run();
  new WorkforceService(db).seed();
  return db;
}

test('explicit role wins over task hints and invalid roles are rejected', () => {
  const db = setup();
  const chosen = selectRoleForTask(db, 'wi_front', { requestedRole: 'backend-engineer' });
  assert.equal(chosen.role, 'backend-engineer');
  assert.equal(chosen.source, 'explicit');
  assert.throws(() => selectRoleForTask(db, 'wi_front', { requestedRole: 'not-a-role' }), /unknown, archived or disabled/);
});

test('selected agent role maps to workforce role and is organization-scoped', () => {
  const db = setup();
  const chosen = selectRoleForTask(db, 'wi_sec', { agentId: 'ag_test' });
  assert.equal(chosen.role, 'test-automation-engineer');
  assert.equal(chosen.source, 'agent');
  assert.ok(chosen.rationale.some((r) => r.includes('QA Agent')));
  assert.throws(() => selectRoleForTask(db, 'wi_sec', { agentId: 'ag_other' }), /another organization/);
});

test('task capabilities select a relevant role instead of a hardcoded backend role', () => {
  const db = setup();
  const front = selectRoleForTask(db, 'wi_front');
  assert.equal(front.role, 'frontend-engineer');
  assert.equal(front.source, 'inferred');
  const sec = selectRoleForTask(db, 'wi_sec');
  assert.equal(sec.role, 'appsec-engineer');
});

test('project policy role is applied before inference and default fallback is an enabled general role', () => {
  const db = setup();
  const policy = selectRoleForTask(db, 'wi_plain', { projectPolicyRole: 'sre' });
  assert.equal(policy.role, 'sre');
  assert.equal(policy.source, 'project-policy');
  const fallback = selectRoleForTask(db, 'wi_plain');
  assert.equal(fallback.source, 'default');
  assert.ok(['engineering-lead', 'fullstack-engineer', 'backend-engineer'].includes(fallback.role));
});

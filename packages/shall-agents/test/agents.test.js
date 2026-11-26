import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { AgentOrg, AGENT_ROLES } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi1','p1','initiative','Init 1')").run();
  return new AgentOrg(db);
}

test('roles are fixed and validated', () => {
  const org = setup();
  assert.ok(AGENT_ROLES.includes('coordinator'));
  assert.throws(() => org.define({ orgId: 'o1', name: 'X', role: 'wizard' }), /unknown agent role/);
});

test('standard org bootstrap is idempotent and hierarchical', () => {
  const org = setup();
  const first = org.bootstrapStandardOrg('o1');
  assert.equal(first.created, 6);
  assert.equal(first.total, 6);
  const second = org.bootstrapStandardOrg('o1');
  assert.equal(second.created, 0);
  const agents = org.list('o1');
  const coordinator = agents.find((a) => a.role === 'coordinator');
  const arch = agents.find((a) => a.role === 'architect');
  assert.equal(arch.hierarchy_parent_id, coordinator.id);
});

test('assignments bind agents to work items; unassign releases', () => {
  const org = setup();
  org.bootstrapStandardOrg('o1');
  const eng = org.list('o1').find((a) => a.role === 'backend_engineer');
  const a = org.assign({ agentId: eng.id, taskRef: 'wi1' });
  assert.equal(a.status, 'assigned');
  assert.equal(org.team('wi1').length, 1);
  org.unassign(a.id);
  assert.equal(org.team('wi1').length, 0);
});

test('single-coordinator rule per work item (spec §97)', () => {
  const org = setup();
  org.bootstrapStandardOrg('o1');
  const coord = org.list('o1').find((a) => a.role === 'coordinator');
  const coord2 = org.define({ orgId: 'o1', name: 'Coordinator 2', role: 'coordinator' });
  org.assign({ agentId: coord.id, taskRef: 'wi1' });
  assert.throws(() => org.assign({ agentId: coord2.id, taskRef: 'wi1' }), /already has a coordinator/);
});

test('inactive agents and unknown items cannot be assigned', () => {
  const org = setup();
  const a = org.define({ orgId: 'o1', name: 'Rev', role: 'reviewer' });
  org.db.prepare("UPDATE agent_definitions SET lifecycle_status = 'suspended' WHERE id = ?").run(a.id);
  assert.throws(() => org.assign({ agentId: a.id, taskRef: 'wi1' }), /suspended/);
  const b = org.define({ orgId: 'o1', name: 'Rev2', role: 'reviewer' });
  assert.throws(() => org.assign({ agentId: b.id, taskRef: 'nope' }), /work item not found/);
});

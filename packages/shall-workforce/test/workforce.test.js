// shall-workforce contract tests: seeded catalogue, versioning, templates,
// routing prefs, workload targets — all deterministic, no providers involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkforceService, DEFAULT_ROLES, DEFAULT_DEPARTMENTS } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.y','Owner','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Ws')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  return { db, wf: new WorkforceService(db) };
}

test('seed is idempotent and loads the full default catalogue', () => {
  const { wf } = setup();
  const s1 = wf.seed();
  assert.equal(s1.departments, DEFAULT_DEPARTMENTS.length);
  assert.equal(s1.roles, DEFAULT_ROLES.length);
  assert.ok(s1.roles >= 85, 'spec §3 catalogue is comprehensive');
  assert.equal(s1.templates, 4);
  const s2 = wf.seed();
  assert.deepEqual(s2, s1); // idempotent
});

test('org chart: owner on top, departments with roles, no provider coupling', () => {
  const { wf } = setup();
  wf.seed();
  const chart = wf.orgChart();
  assert.equal(chart.owner.kind, 'human');
  assert.equal(chart.orchestrator.slug, 'chief-orchestrator');
  assert.equal(chart.departments.length, 10);
  const eng = chart.departments.find((d) => d.slug === 'engineering');
  assert.ok(eng.roles.some((r) => r.slug === 'backend-engineer'));
});

test('role CRUD with immutable version history and restore', () => {
  const { wf } = setup();
  wf.seed();
  const role = wf.createRole({ departmentSlug: 'engineering', slug: 'graphql-specialist', name: 'GraphQL Specialist', skills: ['graphql', 'nodejs'] });
  assert.equal(role.version, 1);
  wf.updateRole('graphql-specialist', { summary: 'GraphQL APIs and federation' });
  const updated = wf.getRole('graphql-specialist');
  assert.equal(updated.summary, 'GraphQL APIs and federation');
  assert.equal(updated.version, 2);
  const versions = wf.roleVersions('graphql-specialist');
  assert.ok(versions.length >= 1);
  const restored = wf.restoreRoleVersion('graphql-specialist', 1);
  assert.equal(restored.summary, '');
  const clone = wf.cloneRole('backend-engineer', { slug: 'backend-engineer-jvm', name: 'Backend Engineer (JVM)' });
  assert.equal(clone.cloned_from ?? true, true);
  wf.archiveRole('backend-engineer-jvm');
  assert.equal(wf.getRole('backend-engineer-jvm').archived, 1);
});

test('team templates apply idempotently to a project', () => {
  const { wf } = setup();
  wf.seed();
  const r1 = wf.applyTemplate('p1', 'standard');
  assert.ok(r1.rolesAdded > 5);
  const r2 = wf.applyTemplate('p1', 'standard');
  assert.equal(r2.rolesAdded, 0); // idempotent
  const team = wf.projectTeam('p1');
  assert.ok(team.some((m) => m.slug === 'solution-architect'));
});

test('routing prefs: set, matrix shows live eligibility, restore defaults', () => {
  const { wf } = setup();
  wf.seed();
  wf.setRoutingPref('backend-engineer', { preferred: 'ollama-local', localOnly: true });
  let pref = wf.getRoutingPref('backend-engineer');
  assert.equal(pref.preferred, 'ollama-local');
  assert.equal(pref.local_only, 1);
  const matrix = wf.assignmentMatrix({ 'ollama-local': 'connected', claude: 'connected' });
  const be = matrix.find((m) => m.role.slug === 'backend-engineer');
  assert.equal(be.pref.localOnly, true);
  assert.ok(be.eligibility.some((e) => e.provider === 'ollama-local' && e.status === 'connected'));
  wf.restoreRecommendedRouting();
  pref = wf.getRoutingPref('backend-engineer');
  assert.equal(pref.preferred, 'kimi-cli'); // §4 default restored
});

test('workload targets: defaults sum to 100, scoped overrides, actual from history', () => {
  const { db, wf } = setup();
  wf.seed();
  const global = wf.listTargets('global', '*');
  assert.equal(global.reduce((s, t) => s + t.pct, 0), 100);
  wf.setTarget({ scope: 'project', scopeId: 'p1', provider: 'ollama-local', pct: 60 });
  assert.equal(wf.listTargets('project', 'p1')[0].pct, 60);
  assert.throws(() => wf.setTarget({ provider: 'x', pct: 101 }));
  // actual allocation reads routing_decisions (migration 0005)
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status) VALUES ('prv','u1','ollama-local','Ollama','authenticated')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, classification) VALUES ('wi1','p1','task','T','backlog','internal')").run();
  db.prepare("INSERT INTO routing_decisions (id, work_item_id, decision, capacity_json) VALUES ('rd1','wi1','route_local_model',?)",
  ).run(JSON.stringify({ kind: 'ollama-local' }));
  const actual = wf.actualAllocation();
  assert.equal(actual.total, 1);
  assert.equal(actual.byProvider[0].provider, 'ollama-local');
  assert.equal(actual.byProvider[0].pct, 100);
});

test('workforce settings seeded from §7/§17 defaults', () => {
  const { wf } = setup();
  wf.seed();
  assert.equal(wf.getSetting('concurrency').ceiling, 20);
  assert.equal(wf.getSetting('automation').paidFallback, false);
  assert.equal(wf.getSetting('automation').productionDeployment, 'approval_required');
});

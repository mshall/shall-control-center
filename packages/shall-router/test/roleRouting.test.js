import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkforceService } from '@shall/shall-workforce';
import { decideForRole, routeForRole, ROUTING_MODES } from '../src/roleRouting.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','P')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.y','O','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Ws')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, classification) VALUES ('wi1','p1','task','Build API','backlog','internal')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, classification) VALUES ('wi2','p1','task','Secret','backlog','confidential')").run();
  new WorkforceService(db).seed();
  return db;
}

function addLocal(db, identifier, total) {
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status) VALUES (?,?,?,?,'authenticated')")
    .run(`prv_${identifier}`, 'u1', 'ollama-local', 'Ollama');
  db.prepare("INSERT INTO models (id, provider_id, identifier, source, lifecycle) VALUES (?,?,?,'ollama','active')")
    .run(`m_${identifier}`, `prv_${identifier}`, identifier);
  if (total != null) {
    db.prepare("INSERT INTO model_scores (model_id, total, level) VALUES (?,?,'verified')").run(`m_${identifier}`, total);
  }
}

function addCli(db, kind, unattended = true) {
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json) VALUES (?,?,?,?,'authenticated',?)")
    .run(`prv_${kind}`, 'u1', kind, kind, JSON.stringify({ unattendedEligible: unattended }));
}

test('role routing: role preference wins among eligible providers', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli'); addCli(db, 'claude');
  const d = decideForRole(db, 'wi1', 'backend-engineer'); // §4 pref: kimi-cli
  assert.equal(d.decision, 'route_provider_cli');
  assert.equal(d.capacity.kind, 'kimi-cli');
  assert.ok(d.rationale.some((r) => r.includes('preference boost')));
});

test('local model with strong benchmark wins in local_only mode', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli');
  const d = decideForRole(db, 'wi1', 'backend-engineer', { mode: 'local_only' });
  assert.equal(d.decision, 'route_local_model');
  assert.equal(d.capacity.identifier, 'qwen3-coder:30b');
});

test('confidential items never route to external providers even with prefs', () => {
  const db = setup();
  addCli(db, 'claude');
  const d = decideForRole(db, 'wi2', 'chief-orchestrator'); // prefers claude
  assert.notEqual(d.decision, 'route_provider_cli');
  assert.ok(d.rationale.some((r) => r.includes('forbids external providers')));
});

test('min_benchmark gates out unknown/weak models honestly', () => {
  const db = setup();
  addLocal(db, 'weak:7b', 40);
  addLocal(db, 'unscored:13b', null);
  db.prepare("UPDATE routing_prefs SET min_benchmark = 70 WHERE role_id = (SELECT id FROM agent_roles WHERE slug='backend-engineer')").run();
  const d = decideForRole(db, 'wi1', 'backend-engineer', { mode: 'local_only' });
  assert.equal(d.decision, 'waiting');
  assert.ok(d.rationale.some((r) => r.includes('benchmark unknown')));
});

test('role max_classification ceiling is enforced', () => {
  const db = setup();
  addCli(db, 'claude');
  db.prepare("UPDATE routing_prefs SET max_classification = 'internal' WHERE role_id = (SELECT id FROM agent_roles WHERE slug='product-manager')").run();
  const d = decideForRole(db, 'wi2', 'product-manager');
  assert.equal(d.decision, 'waiting');
  assert.ok(d.rationale.some((r) => r.includes('exceeds role ceiling')));
});

test('modes rebalance weights and rationale shows the score breakdown', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  const d = decideForRole(db, 'wi1', 'backend-engineer', { mode: 'max_quality' });
  assert.deepEqual(d.weights, ROUTING_MODES.max_quality);
  assert.ok(d.rationale.some((r) => r.includes('weighted score')));
  const persisted = routeForRole(db, 'wi1', 'backend-engineer');
  const row = db.prepare('SELECT * FROM routing_decisions WHERE id = ?').get(persisted.id);
  assert.match(row.rationale_json, /role: backend-engineer/);
});

test('disabled role and unknown role are refused', () => {
  const db = setup();
  assert.throws(() => decideForRole(db, 'wi1', 'no-such-role'), /role not found/);
  db.prepare("UPDATE agent_roles SET enabled = 0 WHERE slug = 'backend-engineer'").run();
  assert.throws(() => decideForRole(db, 'wi1', 'backend-engineer'), /disabled/);
});

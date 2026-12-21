import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkforceService } from '@shall/shall-workforce';
import { decide, route, latestDecision, taskCategoryForWorkItem } from '../src/index.js';
import { decideForRole } from '../src/roleRouting.js';

function baseSetup() {
  const db = openStore(':memory:'); migrate(db);
  db.prepare("INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO work_items (id,project_id,kind,title) VALUES ('wi1','p1','feature','Build the thing')").run();
  return db;
}
function addLocalModel(db, id, identifier, lifecycle, total) {
  db.prepare("INSERT INTO models (id,source,identifier,lifecycle) VALUES (?, 'ollama', ?, ?)").run(id, identifier, lifecycle);
  if (total != null) db.prepare("INSERT INTO model_scores (model_id,level,total) VALUES (?, 'verified', ?)").run(id, total);
}
function setChampion(db, category, identifier, reviewId = null) {
  db.prepare("INSERT INTO model_champions (task_category,model_identifier,model_version,review_id,promoted_at,updated_at) VALUES (?,?,?,?,?,?)").run(category, identifier, '2', reviewId, '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
}

test('main router prefers a live-eligible promoted champion for the work-item task category', () => {
  const db = baseSetup();
  addLocalModel(db, 'm1', 'qwen3-coder:30b', 'active', 91.5);
  addLocalModel(db, 'm2', 'qwen2.5-coder:7b', 'active', 85);
  setChampion(db, 'code_generation', 'qwen2.5-coder:7b');
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'route_local_model');
  assert.equal(d.capacity.identifier, 'qwen2.5-coder:7b');
  assert.equal(d.capacity.champion, true);
  assert.equal(d.capacity.taskCategory, 'code_generation');
  assert.equal(d.capacity.championReviewId, null);
  assert.ok(d.rationale.some((r) => r.includes('model champion for "code_generation"')));
  assert.ok(d.alternatives[0].championForCategory === 'code_generation');
  assert.equal(taskCategoryForWorkItem({ kind: 'bug' }), 'debugging');
  assert.equal(taskCategoryForWorkItem({ kind: 'research_spike' }), 'architecture_analysis');
});

test('champion preference never picks an ineligible model and supports explicit category override', () => {
  const db = baseSetup();
  addLocalModel(db, 'm1', 'qwen3-coder:30b', 'active', 91.5);
  addLocalModel(db, 'm2', 'qwen2.5-coder:7b', 'active', 85);
  setChampion(db, 'code_generation', 'missing:1b');
  const fallback = decide(db, 'wi1');
  assert.equal(fallback.capacity.identifier, 'qwen3-coder:30b');
  assert.equal(fallback.capacity.champion, undefined);
  assert.ok(fallback.rationale.some((r) => r.includes('not currently live-eligible')));
  db.prepare("UPDATE model_champions SET model_identifier = 'qwen2.5-coder:7b' WHERE task_category = 'code_generation'").run();
  assert.equal(decide(db, 'wi1').capacity.identifier, 'qwen2.5-coder:7b');
  db.prepare("DELETE FROM model_champions").run();
  setChampion(db, 'debugging', 'qwen2.5-coder:7b');
  const explicit = decide(db, 'wi1', { taskCategory: 'debugging' });
  assert.equal(explicit.capacity.identifier, 'qwen2.5-coder:7b');
  assert.equal(explicit.capacity.taskCategory, 'debugging');
  assert.throws(() => decide(db, 'wi1', { taskCategory: 'made_up' }), /invalid model task category/);
});

test('champion-aware decision persists with the routing audit record', () => {
  const db = baseSetup();
  addLocalModel(db, 'm1', 'qwen3-coder:30b', 'active', 91.5);
  addLocalModel(db, 'm2', 'qwen2.5-coder:7b', 'active', 85);
  setChampion(db, 'code_generation', 'qwen2.5-coder:7b');
  const r = route(db, 'wi1');
  const latest = latestDecision(db, 'wi1');
  assert.equal(r.capacity.champion, true);
  assert.equal(latest.capacity.champion, true);
  assert.equal(latest.capacity.identifier, 'qwen2.5-coder:7b');
  assert.ok(latest.rationale.some((line) => line.includes('model champion')));
});

test('role routing accepts a live champion boost while still enforcing role gates', () => {
  const db = baseSetup();
  db.prepare("INSERT INTO work_items (id,project_id,kind,title,stage,classification) VALUES ('wi2','p1','task','Build API','backlog','internal')").run();
  db.prepare("INSERT INTO work_items (id,project_id,kind,title,stage,classification) VALUES ('wi3','p1','task','Secret','backlog','confidential')").run();
  new WorkforceService(db).seed();
  const addLocal = (identifier, total) => {
    db.prepare("INSERT INTO providers (id,user_id,kind,display_name,auth_status) VALUES (?,?,?,?,'authenticated')").run(`prv_${identifier}`, 'u1', 'ollama-local', 'Ollama');
    db.prepare("INSERT INTO models (id,provider_id,identifier,source,lifecycle) VALUES (?,?,?,'ollama','active')").run(`m_${identifier}`, `prv_${identifier}`, identifier);
    db.prepare("INSERT INTO model_scores (model_id,total,level) VALUES (?,?,'verified')").run(`m_${identifier}`, total);
  };
  addLocal('qwen3-coder:30b', 84); addLocal('qwen2.5-coder:7b', 82);
  setChampion(db, 'code_generation', 'qwen2.5-coder:7b');
  const d = decideForRole(db, 'wi2', 'backend-engineer', { mode: 'local_only' });
  assert.equal(d.decision, 'route_local_model');
  assert.equal(d.capacity.identifier, 'qwen2.5-coder:7b');
  assert.equal(d.capacity.champion, true);
  assert.equal(d.capacity.championForCategory, 'code_generation');
  assert.ok(d.rationale.some((r) => r.includes('champion preference boost +0.05')));
  // A role benchmark gate still wins over the champion preference.
  db.prepare("UPDATE routing_prefs SET min_benchmark = 90 WHERE role_id = (SELECT id FROM agent_roles WHERE slug='backend-engineer')").run();
  const gated = decideForRole(db, 'wi2', 'backend-engineer', { mode: 'local_only' });
  assert.equal(gated.decision, 'waiting');
  db.prepare("UPDATE routing_prefs SET min_benchmark = NULL WHERE role_id = (SELECT id FROM agent_roles WHERE slug='backend-engineer')").run();
  // Confidential work remains local-only in role routing; champion is local and therefore allowed.
  const confidential = decideForRole(db, 'wi3', 'backend-engineer', { mode: 'local_only' });
  assert.equal(confidential.decision, 'route_local_model');
  assert.equal(confidential.capacity.identifier, 'qwen2.5-coder:7b');
});

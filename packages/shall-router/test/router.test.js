import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { decide, route, latestDecision, displayTotal } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi1','p1','feature','Build the thing')").run();
  return db;
}

function addLocalModel(db, id, identifier, lifecycle, total) {
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES (?, 'ollama', ?, ?)").run(id, identifier, lifecycle);
  if (total != null) db.prepare("INSERT INTO model_scores (model_id, level, total) VALUES (?, 'verified', ?)").run(id, total);
}

function addProvider(db, kind, unattended) {
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json) VALUES (?,?,?,?,'authenticated',?)")
    .run(`pr_${kind}`, 'u1', kind, kind, JSON.stringify({ loggedIn: true, unattendedEligible: unattended, method: 'subscription' }));
}

test('displayTotal computes weighted mean from categories when total is NULL', () => {
  assert.equal(displayTotal({ total: 80 }), 80);
  assert.equal(displayTotal({ total: null, categories_json: '{"a":80,"b":60}' }), null); // no scored status — never guessed
  assert.equal(displayTotal({ total: null, categories_json: '{"a":{"status":"scored","value":83},"b":{"value":67}}' }), 83);
  assert.equal(displayTotal({ total: null, categories_json: '{"a":{"status":"scored","value":80,"weight":2},"b":{"status":"scored","value":60,"weight":1}}' }), 73.3);
  assert.equal(displayTotal({ total: null, categories_json: '{}' }), null);
});

test('best scored local model wins over providers', () => {
  const db = setup();
  addLocalModel(db, 'm1', 'qwen3-coder:30b', 'active', 91.5);
  addLocalModel(db, 'm2', 'qwen2.5-coder:7b', 'active', 85);
  addProvider(db, 'codex', true);
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'route_local_model');
  assert.equal(d.capacity.identifier, 'qwen3-coder:30b');
  assert.ok(d.alternatives.some((a) => a.identifier === 'qwen2.5-coder:7b'));
});

test('falls back to subscription CLI when no local model exists', () => {
  const db = setup();
  addProvider(db, 'codex', true);
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'route_provider_cli');
  assert.equal(d.capacity.kind, 'codex');
});

test('authenticated but unattended-ineligible provider becomes a queued handoff', () => {
  const db = setup();
  addProvider(db, 'copilot', false);
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'queued_handoff');
  assert.equal(d.capacity.unattended, false);
});

test('confidential work never routes to external providers', () => {
  const db = setup();
  db.prepare("UPDATE work_items SET classification = 'confidential' WHERE id = 'wi1'").run();
  addProvider(db, 'codex', true);
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'waiting');
  assert.ok(d.rationale.some((r) => r.includes('confidential')));
});

test('no capacity at all waits honestly', () => {
  const db = setup();
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'waiting');
});

test('unscored local model is used with a confidence caveat', () => {
  const db = setup();
  addLocalModel(db, 'm1', 'gpt-oss:20b', 'active', null);
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'route_local_model');
  assert.ok(d.rationale.some((r) => r.includes('no benchmark yet')));
});

test('route persists and latestDecision reads it back', () => {
  const db = setup();
  addLocalModel(db, 'm1', 'qwen3-coder:30b', 'active', 91.5);
  const r = route(db, 'wi1');
  assert.ok(r.id.startsWith('rd_'));
  const latest = latestDecision(db, 'wi1');
  assert.equal(latest.decision, 'route_local_model');
  assert.equal(latest.capacity.identifier, 'qwen3-coder:30b');
  assert.ok(Array.isArray(latest.rationale));
});

test('discovered (non-active) local models are not candidates', () => {
  const db = setup();
  addLocalModel(db, 'm1', 'qwen3-coder-next:q4', 'discovered', 99);
  const d = decide(db, 'wi1');
  assert.equal(d.decision, 'waiting');
});

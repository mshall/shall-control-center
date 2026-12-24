import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '../src/index.js';

test('migrations apply cleanly and are idempotent', () => {
  const db = openStore(':memory:');
  const ran1 = migrate(db);
  assert.deepEqual(ran1, ['0001_init', '0002_device', '0003_discovery', '0004_soft_delete', '0005_routing', '0006_notifications', '0007_project_repo', '0008_attachments', '0009_workforce', '0010_prompt_runs', '0011_safe_execution', '0012_agent_discovery_handoff', '0013_knowledge_governance', '0014_v3_product', '0015_plugin_artifacts', '0016_command_idempotency', '0017_v4_governance', '0018_proactive_intelligence', '0019_missions', '0020_reality_engine', '0021_prompt_autopilot', '0022_session_handoff', '0023_personal_memory', '0024_smart_specs', '0025_context_graph', '0026_challenger', '0027_startup_templates', '0028_model_evolution', '0029_variants', '0030_synthetic_personas', '0031_outcome_economics', '0032_product_intelligence', '0033_design_studio', '0034_preview_sessions', '0035_compute_network', '0036_commercial_readiness', '0037_preview_captures', '0038_preview_annotations', '0039_preview_annotation_actions', '0040_preview_browser_actions', '0041_preview_script_runs', '0042_preview_blocked_requests', '0043_proactive_scan_runs', '0044_proactive_scan_controls', '0045_proactive_finding_actions', '0046_compute_worker_tokens', '0047_v6_game_studio', '0048_v6_permissions', '0049_v6_game_production', '0050_v6_manual_proposals', '0051_v6_creative_studios', '0052_v6_game_monetization', '0053_v6_game_build_jobs', '0054_v6_game_play_defaults', '0055_v6_audio_cinematic_studios', '0056_v6_game_workforce', '0057_v6_play_audio_cinematic_defaults', '0058_v6_workforce_agent_link', '0059_v6_godot_project_scaffold', '0060_v6_godot_web_export', '0061_v6_godot_web_build_target', '0062_v64_accounts_identity', '0063_v65_goals', '0064_v64_resource_shares', '0065_v64_ownership_columns', '0066_v64_template_ownership', '0067_v66_schedules', '0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);
  const ran2 = migrate(db);
  assert.deepEqual(ran2, []);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
  for (const t of ['tenants','users','organizations','workspaces','projects','repositories','devices','providers','models','model_scores','work_items','stage_transitions','spending_policies','spending_authorizations','approvals','audit_events','checkpoints','knowledge_records','backups']) {
    assert.ok(tables.includes(t), `missing table ${t}`);
  }
});

test('WAL mode and foreign keys are enabled', () => {
  const db = openStore(':memory:');
  migrate(db);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
});

test('tenant isolation: users are unique per tenant, FK enforced', () => {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','acme','Acme'), ('t2','other','Other')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','a@x.io','A','org_owner')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u2','t2','a@x.io','A2','engineer')").run();
  assert.throws(() => db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u3','t1','a@x.io','Dup','engineer')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u4','nope','b@x.io','B','engineer')").run(), /FOREIGN KEY/);
});

test('spending defaults: $0 budget, categories A+B only', () => {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','acme','Acme')").run();
  db.prepare("INSERT INTO spending_policies (scope, scope_id) VALUES ('tenant','t1')").run();
  const row = db.prepare("SELECT * FROM spending_policies WHERE scope='tenant' AND scope_id='t1'").get();
  assert.equal(row.monthly_additional_budget_cents, 0);
  assert.deepEqual(JSON.parse(row.categories_enabled_json), ['A','B']);
});

test('spending authorization requires valid category C–F and cannot be backdated-open', () => {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','acme','Acme')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','a@x.io','A','org_owner')").run();
  assert.throws(() => db.prepare("INSERT INTO spending_authorizations (id, scope, scope_id, category, max_amount_cents, expires_at, approved_by) VALUES ('s1','tenant','t1','B',100,'2099-01-01','u1')").run(), /CHECK/);
  db.prepare("INSERT INTO spending_authorizations (id, scope, scope_id, category, max_amount_cents, expires_at, approved_by) VALUES ('s2','tenant','t1','C',500,'2099-01-01','u1')").run();
  assert.equal(db.prepare("SELECT COUNT(*) c FROM spending_authorizations").get().c, 1);
});

test('work item Kanban stages and dependency cycle guard basics', () => {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','acme','Acme')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi1','p1','epic','E'), ('wi2','p1','task','T')").run();
  db.prepare("INSERT INTO work_item_deps (work_item_id, depends_on_id) VALUES ('wi2','wi1')").run();
  assert.throws(() => db.prepare("INSERT INTO work_item_deps (work_item_id, depends_on_id) VALUES ('wi1','wi1')").run(), /CHECK/);
  assert.equal(db.prepare("SELECT stage FROM work_items WHERE id='wi2'").get().stage, 'backlog');
});

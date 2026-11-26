-- Shall Control Center canonical store — schema v1 (see docs/architecture/DATABASE.md)
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL, display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('platform_admin','org_owner','org_admin','engineering_director','project_admin','engineer','reviewer','deployment_approver','observer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','suspended')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (tenant_id, email)
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS org_members (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  org_role TEXT NOT NULL, PRIMARY KEY (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL, revoked_at TEXT, device_info TEXT
);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id),
  email TEXT NOT NULL, role TEXT NOT NULL, token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL, accepted_at TEXT, created_by TEXT NOT NULL REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL, product_name TEXT, description TEXT, domain TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('existing','greenfield')),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  provider TEXT NOT NULL DEFAULT 'github', owner TEXT, name TEXT NOT NULL,
  url TEXT NOT NULL, default_branch TEXT, local_path TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, os TEXT, arch TEXT, agent_version TEXT,
  state TEXT NOT NULL DEFAULT 'pending_enrollment' CHECK (state IN
    ('pending_enrollment','online','busy','resource_constrained','draining','offline','disconnected','restricted','update_required','revoked')),
  last_heartbeat_at TEXT, capabilities_json TEXT, public_key TEXT,
  enrolled_at TEXT, revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS project_devices (
  project_id TEXT NOT NULL REFERENCES projects(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  permissions_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (project_id, device_id)
);

CREATE TABLE IF NOT EXISTS device_policies (
  device_id TEXT PRIMARY KEY REFERENCES devices(id),
  allowed_paths_json TEXT NOT NULL DEFAULT '[]',
  allowed_providers_json TEXT NOT NULL DEFAULT '[]',
  exec_limits_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS device_telemetry (
  device_id TEXT NOT NULL REFERENCES devices(id), ts TEXT NOT NULL,
  cpu REAL, mem_used INTEGER, mem_pressure TEXT, gpu REAL, disk_free INTEGER
);
CREATE INDEX IF NOT EXISTS idx_telemetry_device_ts ON device_telemetry(device_id, ts);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, display_name TEXT NOT NULL, auth_status TEXT,
  eligibility_json TEXT NOT NULL DEFAULT '{}',
  privacy_status TEXT NOT NULL DEFAULT 'deferred' CHECK (privacy_status IN
    ('verified','unverified','deferred','restricted','approved','rejected')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY, provider_id TEXT REFERENCES providers(id),
  source TEXT NOT NULL, identifier TEXT NOT NULL, publisher TEXT, family TEXT,
  params_total REAL, params_active REAL, arch TEXT, quantization TEXT,
  context_window INTEGER, license TEXT, commercial_eligible INTEGER,
  lifecycle TEXT NOT NULL DEFAULT 'discovered' CHECK (lifecycle IN
    ('discovered','under_evaluation','installing','configuring','benchmarking','qualified','active','restricted','draining','disabled','deprecated','retired','failed')),
  discovered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  verified_at TEXT, provenance_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE (source, identifier)
);

CREATE TABLE IF NOT EXISTS model_scores (
  model_id TEXT NOT NULL REFERENCES models(id),
  level TEXT NOT NULL CHECK (level IN ('preliminary','verified','operational')),
  weights_profile TEXT NOT NULL DEFAULT 'balanced_engineering',
  total REAL, categories_json TEXT NOT NULL DEFAULT '{}',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  evidence_coverage REAL, confidence REAL,
  scored_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (model_id, level, weights_profile)
);

CREATE TABLE IF NOT EXISTS model_installations (
  model_id TEXT NOT NULL REFERENCES models(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  engine TEXT NOT NULL, path TEXT, disk_bytes INTEGER, measured_mem_bytes INTEGER,
  state TEXT NOT NULL DEFAULT 'installed',
  installed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (model_id, device_id, engine)
);

CREATE TABLE IF NOT EXISTS benchmark_definitions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL,
  tech_category TEXT NOT NULL, definition_json TEXT NOT NULL,
  UNIQUE (name, version)
);

CREATE TABLE IF NOT EXISTS benchmark_runs (
  id TEXT PRIMARY KEY, model_id TEXT NOT NULL REFERENCES models(id),
  device_id TEXT REFERENCES devices(id),
  definition_id TEXT NOT NULL REFERENCES benchmark_definitions(id),
  config_json TEXT NOT NULL DEFAULT '{}', metrics_json TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  started_at TEXT, finished_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_definitions (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL, role TEXT NOT NULL, responsibilities TEXT,
  hierarchy_parent_id TEXT REFERENCES agent_definitions(id),
  provider_policy TEXT NOT NULL DEFAULT 'AUTO',
  model_policy TEXT NOT NULL DEFAULT 'AUTO',
  device_policy TEXT NOT NULL DEFAULT 'AUTO_DEVICE',
  instructions TEXT, scopes_json TEXT NOT NULL DEFAULT '{}',
  budgets_json TEXT NOT NULL DEFAULT '{}',
  lifecycle_status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS agent_assignments (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent_definitions(id),
  task_ref TEXT, provider_id TEXT REFERENCES providers(id),
  model_id TEXT REFERENCES models(id), device_id TEXT REFERENCES devices(id),
  status TEXT NOT NULL DEFAULT 'assigned',
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS work_items (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  parent_id TEXT REFERENCES work_items(id),
  kind TEXT NOT NULL CHECK (kind IN
    ('initiative','epic','feature','story','task','subtask','bug','tech_debt','security_finding','incident','research_spike')),
  title TEXT NOT NULL, description TEXT, acceptance_json TEXT NOT NULL DEFAULT '[]',
  priority TEXT NOT NULL DEFAULT 'medium', severity TEXT,
  stage TEXT NOT NULL DEFAULT 'backlog' CHECK (stage IN
    ('backlog','refinement','to_do','in_progress','code_review','security_review','testing','uat','ready_for_deployment','deployment_approval','deploying','post_deployment_verification','done',
     'blocked','failed','waiting_for_dependency','waiting_for_agent','waiting_for_approval','waiting_for_provider_quota','waiting_for_device','waiting_for_resources','waiting_for_authorized_execution_capacity','reopened','rolling_back','rolled_back','cancelled')),
  classification TEXT NOT NULL DEFAULT 'internal' CHECK (classification IN
    ('public','internal','confidential','highly_confidential','restricted')),
  provider_policy TEXT NOT NULL DEFAULT 'AUTO', model_policy TEXT NOT NULL DEFAULT 'AUTO',
  device_policy TEXT NOT NULL DEFAULT 'AUTO_DEVICE', context_version TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT, completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_work_items_project_stage ON work_items(project_id, stage);

CREATE TABLE IF NOT EXISTS work_item_deps (
  work_item_id TEXT NOT NULL REFERENCES work_items(id),
  depends_on_id TEXT NOT NULL REFERENCES work_items(id),
  PRIMARY KEY (work_item_id, depends_on_id),
  CHECK (work_item_id <> depends_on_id)
);

CREATE TABLE IF NOT EXISTS stage_transitions (
  id TEXT PRIMARY KEY, work_item_id TEXT NOT NULL REFERENCES work_items(id),
  from_stage TEXT NOT NULL, to_stage TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}', actor TEXT NOT NULL,
  ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS spending_policies (
  scope TEXT NOT NULL, scope_id TEXT NOT NULL,
  monthly_additional_budget_cents INTEGER NOT NULL DEFAULT 0,
  categories_enabled_json TEXT NOT NULL DEFAULT '["A","B"]',
  PRIMARY KEY (scope, scope_id)
);

CREATE TABLE IF NOT EXISTS spending_authorizations (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, scope_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('C','D','E','F')),
  provider TEXT, service TEXT, max_amount_cents INTEGER NOT NULL,
  expires_at TEXT NOT NULL, approved_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS cost_records (
  id TEXT PRIMARY KEY, ts TEXT NOT NULL, source TEXT NOT NULL,
  category TEXT, amount_cents INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('actual','estimated')), note TEXT
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, scope TEXT NOT NULL, scope_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','approved','rejected','expired','invalidated')),
  requested_by TEXT, decided_by TEXT, decided_at TEXT, expires_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY, ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tenant_id TEXT, user_id TEXT, device_id TEXT, project_id TEXT, work_item_id TEXT,
  action TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_ts ON audit_events(tenant_id, ts);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY, work_item_id TEXT REFERENCES work_items(id),
  agent_id TEXT, provider_id TEXT, model_id TEXT, device_id TEXT,
  context_version TEXT, status TEXT NOT NULL, milestone TEXT,
  git_rev TEXT, branch TEXT, worktree TEXT,
  changed_files_json TEXT NOT NULL DEFAULT '[]', snapshot_ref TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS knowledge_records (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  repository_id TEXT REFERENCES repositories(id),
  category TEXT NOT NULL, content TEXT NOT NULL, source_uri TEXT,
  git_rev TEXT, doc_version TEXT, content_hash TEXT NOT NULL,
  classification TEXT NOT NULL DEFAULT 'internal',
  approval_status TEXT NOT NULL DEFAULT 'imported',
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT, verified_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_knowledge_project ON knowledge_records(project_id, category);

CREATE TABLE IF NOT EXISTS context_packages (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  version INTEGER NOT NULL, manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (project_id, version)
);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY, ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  destination TEXT NOT NULL, manifest_json TEXT NOT NULL,
  size_bytes INTEGER, integrity_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed'
);

CREATE TABLE IF NOT EXISTS recovery_tests (
  id TEXT PRIMARY KEY, backup_id TEXT NOT NULL REFERENCES backups(id),
  started_at TEXT NOT NULL, finished_at TEXT, result_json TEXT
);

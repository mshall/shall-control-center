-- 0012_agent_discovery_handoff — read-only installed-agent inventory,
-- owner-selected registration/enablement and honest manual handoffs.

CREATE TABLE IF NOT EXISTS agent_integrations (
  agent_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'cli',
  cost_category TEXT NOT NULL DEFAULT 'unknown',
  local_or_remote TEXT NOT NULL DEFAULT 'unknown',
  installed INTEGER NOT NULL DEFAULT 0,
  install_path TEXT,
  version TEXT,
  runtime_status TEXT NOT NULL DEFAULT 'unknown',
  auth_status TEXT NOT NULL DEFAULT 'unknown',
  health_status TEXT NOT NULL DEFAULT 'unknown',
  compatibility TEXT NOT NULL DEFAULT 'unknown',
  available_models_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  execution_modes_json TEXT NOT NULL DEFAULT '[]',
  required_config TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  selected INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 0,
  last_verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS project_agent_availability (
  project_id TEXT NOT NULL REFERENCES projects(id),
  agent_key TEXT NOT NULL REFERENCES agent_integrations(agent_key),
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (project_id, agent_key)
);

CREATE TABLE IF NOT EXISTS agent_handoffs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  agent_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','imported','cancelled')),
  task_package_json TEXT NOT NULL,
  result_text TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  imported_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_project ON agent_handoffs(project_id, created_at);

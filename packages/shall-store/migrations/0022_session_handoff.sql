-- 0022_session_handoff — versioned portable handoff packages built only from
-- authorized canonical records. Packages do not grant permissions or hidden
-- provider reasoning; claim/revoke ownership transitions are recorded.

CREATE TABLE IF NOT EXISTS handoff_packages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES prompt_runs(id) ON DELETE SET NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','claimed','revoked')),
  target_agent TEXT,
  target_provider TEXT,
  data_classification TEXT NOT NULL DEFAULT 'project_confidential'
    CHECK (data_classification IN ('project_internal','project_confidential','local_only')),
  objective TEXT NOT NULL,
  exclusions TEXT,
  package_json TEXT NOT NULL,
  package_hash TEXT NOT NULL,
  resource_budget_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT 'owner',
  claimed_at TEXT,
  revoked_at TEXT,
  revoked_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_handoff_packages_project ON handoff_packages(project_id, prompt_id, version);

CREATE TABLE IF NOT EXISTS handoff_events (
  id TEXT PRIMARY KEY,
  handoff_id TEXT NOT NULL REFERENCES handoff_packages(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('created','claimed','revoked')),
  actor TEXT NOT NULL DEFAULT 'owner',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_handoff_events_handoff ON handoff_events(handoff_id, created_at);

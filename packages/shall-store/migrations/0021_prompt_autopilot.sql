-- 0021_prompt_autopilot — gap analysis and bounded correction-cycle records.
-- Autopilot reads canonical prompt requirements/acceptance criteria; gaps link
-- to corrective prompt runs rather than creating another task history.

CREATE TABLE IF NOT EXISTS autopilot_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES prompt_runs(id) ON DELETE SET NULL,
  scope TEXT NOT NULL CHECK (scope IN ('prompt','project')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','drafted','correcting','verifying','verified','stopped')),
  cycle INTEGER NOT NULL DEFAULT 1 CHECK (cycle > 0),
  config_json TEXT NOT NULL DEFAULT '{}',
  gap_count INTEGER NOT NULL DEFAULT 0,
  stopped_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_project ON autopilot_runs(project_id, created_at);

CREATE TABLE IF NOT EXISTS autopilot_gaps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES autopilot_runs(id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES prompt_runs(id) ON DELETE SET NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('prompt','acceptance_criterion','prompt_requirement')),
  source_id TEXT NOT NULL,
  requirement_key TEXT,
  gap_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  description TEXT NOT NULL,
  evidence TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','drafted','corrected','verified','dismissed')),
  corrective_prompt_id TEXT REFERENCES prompt_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(run_id, source_type, source_id, gap_type)
);
CREATE INDEX IF NOT EXISTS idx_autopilot_gaps_run ON autopilot_gaps(run_id, status, severity);

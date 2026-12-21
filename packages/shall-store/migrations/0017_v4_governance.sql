-- 0017_v4_governance — V4 prompt traceability, strategic objectives and
-- independent verification records. These are governance metadata around the
-- existing prompt/acceptance stores, not a second task engine.

CREATE TABLE IF NOT EXISTS prompt_requirements (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompt_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id),
  requirement_key TEXT NOT NULL,
  wording TEXT NOT NULL,
  human_readable TEXT,
  source_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','implemented','tested','verified','blocked','superseded')),
  assigned_agent TEXT,
  files_json TEXT NOT NULL DEFAULT '[]',
  commits_json TEXT NOT NULL DEFAULT '[]',
  tests_json TEXT NOT NULL DEFAULT '[]',
  evidence TEXT,
  verified_by TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(prompt_id, requirement_key)
);
CREATE INDEX IF NOT EXISTS idx_prompt_requirements_project ON prompt_requirements(project_id, status);

CREATE TABLE IF NOT EXISTS objectives (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id),
  title TEXT NOT NULL,
  business_justification TEXT,
  scope TEXT,
  exclusions TEXT,
  success_criteria_json TEXT NOT NULL DEFAULT '[]',
  owner TEXT,
  dependencies_json TEXT NOT NULL DEFAULT '[]',
  risk_assessment TEXT,
  budget TEXT,
  deadline TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','active','blocked','completed','cancelled')),
  evidence TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_objectives_project ON objectives(project_id, status);

CREATE TABLE IF NOT EXISTS objective_milestones (
  id TEXT PRIMARY KEY,
  objective_id TEXT NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','in_progress','blocked','done','cancelled')),
  due_at TEXT,
  evidence TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_objective_milestones_objective ON objective_milestones(objective_id, position);

CREATE TABLE IF NOT EXISTS verification_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  prompt_id TEXT REFERENCES prompt_runs(id),
  title TEXT NOT NULL,
  scope TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  reviewer TEXT,
  independence_confirmed INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_verification_runs_project ON verification_runs(project_id, status);

CREATE TABLE IF NOT EXISTS verification_findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES verification_runs(id) ON DELETE CASCADE,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  title TEXT NOT NULL,
  detail TEXT,
  reproducible_evidence TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','fixed','verified','accepted_risk')),
  corrective_prompt_id TEXT REFERENCES prompt_runs(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_verification_findings_run ON verification_findings(run_id, status);

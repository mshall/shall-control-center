-- 0030_synthetic_personas — configurable synthetic user personas and journey
-- results. Results are explicitly synthetic/automated evidence, never genuine
-- human usability research or customer feedback.

CREATE TABLE IF NOT EXISTS synthetic_personas (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  goals_json TEXT NOT NULL DEFAULT '[]',
  experience_level TEXT NOT NULL DEFAULT 'intermediate' CHECK (experience_level IN ('novice','intermediate','expert')),
  language TEXT NOT NULL DEFAULT 'en',
  accessibility_needs TEXT,
  device TEXT,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  domain_knowledge TEXT,
  expected_workflows_json TEXT NOT NULL DEFAULT '[]',
  expected_outcomes_json TEXT NOT NULL DEFAULT '[]',
  allowed_test_data TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_synthetic_personas_project ON synthetic_personas(project_id, name);

CREATE TABLE IF NOT EXISTS synthetic_journey_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL REFERENCES synthetic_personas(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'synthetic',
  application_url TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','completed','failed','cancelled')),
  task_success INTEGER CHECK (task_success IN (0,1)),
  interactions INTEGER,
  duration_ms INTEGER,
  validation_failures INTEGER NOT NULL DEFAULT 0,
  navigation_issues INTEGER NOT NULL DEFAULT 0,
  missing_feedback INTEGER NOT NULL DEFAULT 0,
  unnecessary_steps INTEGER NOT NULL DEFAULT 0,
  recovery_notes TEXT,
  accessibility_issues TEXT,
  mobile_issues TEXT,
  missing_permissions TEXT,
  evidence TEXT,
  notes TEXT,
  recorded_by TEXT,
  recorded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_synthetic_journey_runs_project ON synthetic_journey_runs(project_id, persona_id, status);

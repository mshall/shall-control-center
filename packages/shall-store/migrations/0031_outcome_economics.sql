-- 0031_outcome_economics — verified outcome events and resource usage records.
-- Costs remain classed separately (actual billed, existing subscription,
-- allocated subscription, incremental spend, local estimate, unavailable) so
-- no subscription fee is divided into arbitrary per-task costs.

CREATE TABLE IF NOT EXISTS outcome_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES prompt_runs(id) ON DELETE SET NULL,
  outcome_type TEXT NOT NULL CHECK (outcome_type IN ('verified_feature','corrected_defect','successful_pull_request','completed_user_journey','verified_requirement')),
  agent TEXT,
  provider TEXT,
  model TEXT,
  role TEXT,
  task_type TEXT,
  evidence TEXT NOT NULL,
  verified_by TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_outcome_events_project ON outcome_events(project_id, occurred_at, outcome_type);

CREATE TABLE IF NOT EXISTS resource_usage (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES prompt_runs(id) ON DELETE SET NULL,
  agent TEXT,
  provider TEXT,
  model TEXT,
  role TEXT,
  task_type TEXT,
  cost_class TEXT NOT NULL CHECK (cost_class IN ('actual_billed','existing_subscription','allocated_subscription','incremental_spend','local_estimated','unavailable')),
  amount_usd REAL CHECK (amount_usd IS NULL OR amount_usd >= 0),
  allocation_method TEXT,
  tokens_input INTEGER CHECK (tokens_input IS NULL OR tokens_input >= 0),
  tokens_output INTEGER CHECK (tokens_output IS NULL OR tokens_output >= 0),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  evidence TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (cost_class = 'unavailable' OR amount_usd IS NOT NULL),
  CHECK (cost_class <> 'allocated_subscription' OR allocation_method IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_resource_usage_project ON resource_usage(project_id, recorded_at, cost_class);

-- 0029_variants — parallel implementation variant groups, measurements,
-- comparisons and recorded selection. Selecting a variant never auto-merges;
-- worktrees/branches remain isolated and linked to the existing worktrees store.

CREATE TABLE IF NOT EXISTS variant_groups (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  variant_type TEXT NOT NULL DEFAULT 'code_implementation'
    CHECK (variant_type IN ('ui_design','architecture_design','code_implementation','performance_optimization','product_workflow','documentation','business_proposal')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','comparing','selected','archived')),
  selected_variant_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_variant_groups_project ON variant_groups(project_id, status);

CREATE TABLE IF NOT EXISTS variants (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES variant_groups(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  agent_name TEXT,
  provider_name TEXT,
  worktree_id TEXT REFERENCES worktrees(id) ON DELETE SET NULL,
  branch TEXT,
  commit_ref TEXT,
  preview_url TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','implemented','tested','rejected','selected')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(group_id, label)
);
CREATE INDEX IF NOT EXISTS idx_variants_group ON variants(group_id, status);

CREATE TABLE IF NOT EXISTS variant_measurements (
  id TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  metric TEXT NOT NULL CHECK (metric IN ('visual_quality','usability','accessibility','functional_correctness','acceptance_criteria','performance','maintainability','component_reuse','test_coverage','implementation_complexity','incremental_cost','execution_time')),
  value REAL NOT NULL,
  unit TEXT,
  higher_is_better INTEGER NOT NULL DEFAULT 1 CHECK (higher_is_better IN (0,1)),
  subjective INTEGER NOT NULL DEFAULT 0 CHECK (subjective IN (0,1)),
  evidence TEXT NOT NULL,
  measured_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(variant_id, metric)
);
CREATE INDEX IF NOT EXISTS idx_variant_measurements_variant ON variant_measurements(variant_id, metric);

CREATE TABLE IF NOT EXISTS variant_decisions (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES variant_groups(id) ON DELETE CASCADE,
  variant_id TEXT REFERENCES variants(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('selected','rejected')),
  reason TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS variant_decisions_no_update BEFORE UPDATE ON variant_decisions
BEGIN SELECT RAISE(ABORT, 'variant_decisions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS variant_decisions_no_delete BEFORE DELETE ON variant_decisions
BEGIN SELECT RAISE(ABORT, 'variant_decisions is append-only'); END;
CREATE INDEX IF NOT EXISTS idx_variant_decisions_group ON variant_decisions(group_id, created_at);

-- 0049_v6_game_production — GDD approval/traceability, isolated game workspace
-- reference, creative provider catalogue and $0-default cost governance.
ALTER TABLE game_design_docs ADD COLUMN approved_at TEXT;
ALTER TABLE game_design_docs ADD COLUMN approved_by TEXT;
ALTER TABLE game_design_docs ADD COLUMN owner_note TEXT;
ALTER TABLE game_design_docs ADD COLUMN traceability_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE game_projects ADD COLUMN workspace_ref TEXT;

CREATE TABLE IF NOT EXISTS game_budgets (
  game_id TEXT PRIMARY KEY REFERENCES game_projects(id) ON DELETE CASCADE,
  monthly_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (monthly_limit_cents >= 0 AND monthly_limit_cents <= 10000000),
  spent_cents INTEGER NOT NULL DEFAULT 0 CHECK (spent_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS game_cost_events (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('estimate','denied','recorded')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  category TEXT,
  description TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_game_cost_events_game ON game_cost_events(game_id, created_at);

CREATE TABLE IF NOT EXISTS game_creative_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  categories_json TEXT NOT NULL DEFAULT '[]',
  license TEXT,
  cost_class TEXT NOT NULL CHECK (cost_class IN ('free','subscription','metered')),
  integration_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('available','configured','catalog_only','disabled')),
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

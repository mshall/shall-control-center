-- 0056_v6_game_workforce — game production role catalogue and per-game
-- planning assignments. Assignments are planning metadata, not executed agents.
CREATE TABLE IF NOT EXISTS game_workforce_roles (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  discipline TEXT NOT NULL,
  description TEXT NOT NULL,
  responsibilities_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  built_in INTEGER NOT NULL DEFAULT 1 CHECK (built_in IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_workforce_assignments (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  role_slug TEXT NOT NULL REFERENCES game_workforce_roles(slug) ON DELETE CASCADE,
  assignee TEXT NOT NULL DEFAULT 'Owner-planned',
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','inactive')),
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(game_id, role_slug)
);
CREATE INDEX IF NOT EXISTS idx_game_workforce_game ON game_workforce_assignments(game_id, status);

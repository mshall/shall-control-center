-- 0047_v6_game_studio — V6 Game Studio project/GDD/engine registry foundation.
CREATE TABLE IF NOT EXISTS game_projects (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  concept TEXT NOT NULL,
  genre TEXT,
  platforms_json TEXT NOT NULL DEFAULT '[]',
  engine TEXT,
  status TEXT NOT NULL DEFAULT 'concept',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_game_projects_project ON game_projects(project_id, created_at);

CREATE TABLE IF NOT EXISTS game_design_docs (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  sections_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(game_id, version)
);

CREATE TABLE IF NOT EXISTS game_engine_registry (
  id TEXT PRIMARY KEY,
  adapter_key TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT,
  install_path TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('detected','configured','not_detected')),
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  detected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(adapter_key, install_path)
);

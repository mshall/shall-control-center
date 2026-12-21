-- 0051_v6_creative_studios — versioned original game creative assets:
-- characters, world/environment specs and animation clips (plus safe SVG import).
CREATE TABLE IF NOT EXISTS game_creative_assets (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('character','world','animation')),
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  spec_json TEXT NOT NULL DEFAULT '{}',
  svg_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(game_id, kind, name)
);
CREATE INDEX IF NOT EXISTS idx_game_creative_assets_game ON game_creative_assets(game_id, kind, created_at);

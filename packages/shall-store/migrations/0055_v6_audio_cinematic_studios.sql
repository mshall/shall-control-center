-- 0055_v6_audio_cinematic_studios — extend Creative Studio assets to original
-- procedural audio cues and cinematic storyboard specs. Rebuild the asset table
-- to widen its kind constraint safely while preserving existing rows.
ALTER TABLE game_creative_assets RENAME TO game_creative_assets_v51;
DROP INDEX IF EXISTS idx_game_creative_assets_game;
CREATE TABLE game_creative_assets (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('character','world','animation','audio','cinematic')),
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  spec_json TEXT NOT NULL DEFAULT '{}',
  svg_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(game_id, kind, name)
);
INSERT INTO game_creative_assets (id,game_id,kind,name,version,status,spec_json,svg_text,created_at,updated_at)
  SELECT id,game_id,kind,name,version,status,spec_json,svg_text,created_at,updated_at FROM game_creative_assets_v51;
DROP TABLE game_creative_assets_v51;
CREATE INDEX IF NOT EXISTS idx_game_creative_assets_game ON game_creative_assets(game_id, kind, created_at);

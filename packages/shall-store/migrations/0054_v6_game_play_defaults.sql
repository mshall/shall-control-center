-- 0054_v6_game_play_defaults — persisted per-game active Creative Studio
-- selections. Assets remain game-scoped; play links still validate every spec.
ALTER TABLE game_projects ADD COLUMN default_world_asset_id TEXT;
ALTER TABLE game_projects ADD COLUMN default_character_asset_id TEXT;
ALTER TABLE game_projects ADD COLUMN default_animation_asset_id TEXT;

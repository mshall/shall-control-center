-- 0060_v6_godot_web_export — reference to a locally generated Godot web
-- export directory for the minimal scaffold (not the reference web game).
ALTER TABLE game_projects ADD COLUMN engine_export_ref TEXT;

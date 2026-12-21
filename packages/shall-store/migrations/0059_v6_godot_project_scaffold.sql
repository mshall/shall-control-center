-- 0059_v6_godot_project_scaffold — reference to a locally generated Godot 4
-- project scaffold for a game. This is not an export/build artifact.
ALTER TABLE game_projects ADD COLUMN engine_project_ref TEXT;

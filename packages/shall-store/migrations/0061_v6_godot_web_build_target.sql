-- 0061_v6_godot_web_build_target — allow the durable Godot web scaffold export
-- target alongside web_reference and ios_simulator while preserving job rows.
ALTER TABLE game_build_jobs RENAME TO game_build_jobs_v61;
DROP INDEX IF EXISTS idx_game_build_jobs_game;
CREATE TABLE game_build_jobs (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK (target IN ('web_reference','ios_simulator','godot_web')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled','interrupted')),
  current_step INTEGER NOT NULL DEFAULT 0,
  steps_json TEXT NOT NULL DEFAULT '[]',
  result_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);
INSERT INTO game_build_jobs (id,game_id,target,status,current_step,steps_json,result_json,error,attempt_count,created_at,updated_at,started_at,completed_at)
  SELECT id,game_id,target,status,current_step,steps_json,result_json,error,attempt_count,created_at,updated_at,started_at,completed_at FROM game_build_jobs_v61;
DROP TABLE game_build_jobs_v61;
CREATE INDEX IF NOT EXISTS idx_game_build_jobs_game ON game_build_jobs(game_id, created_at);

-- 0053_v6_game_build_jobs — durable, checkpointed build jobs for the feasible
-- local web reference and iOS simulator wrapper builds. No engine build target.
CREATE TABLE IF NOT EXISTS game_build_jobs (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK (target IN ('web_reference','ios_simulator')),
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
CREATE INDEX IF NOT EXISTS idx_game_build_jobs_game ON game_build_jobs(game_id, created_at);

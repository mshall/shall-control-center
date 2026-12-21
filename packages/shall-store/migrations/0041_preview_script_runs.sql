-- 0041_preview_script_runs — owner-triggered, bounded multi-step browser scripts
-- (navigate, click, fill, wait) run in one isolated Chrome profile.
CREATE TABLE IF NOT EXISTS preview_script_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES preview_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  steps_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  final_url TEXT,
  title TEXT,
  text_snippet TEXT,
  error TEXT,
  actor TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_preview_script_runs_session ON preview_script_runs(session_id, created_at);

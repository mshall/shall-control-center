-- 0040_preview_browser_actions — explicit owner-triggered navigate/click actions
-- in an isolated headless Chrome profile, scoped to authorized browser domains.
ALTER TABLE preview_sessions ADD COLUMN current_url TEXT;

CREATE TABLE IF NOT EXISTS preview_actions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES preview_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK (action_type IN ('navigate','click')),
  target TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  final_url TEXT,
  title TEXT,
  text_snippet TEXT,
  error TEXT,
  actor TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_preview_actions_session ON preview_actions(session_id, created_at);

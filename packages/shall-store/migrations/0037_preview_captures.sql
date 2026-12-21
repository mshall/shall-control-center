-- 0037_preview_captures — explicit owner-triggered preview screenshot evidence.
-- Captures are stored under the runtime data directory; no continuous stream.

CREATE TABLE IF NOT EXISTS preview_captures (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES preview_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  file_path TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  captured_at TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_preview_captures_session ON preview_captures(session_id, captured_at);

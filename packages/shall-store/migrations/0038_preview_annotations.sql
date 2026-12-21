-- 0038_preview_annotations — explicit owner annotations on preview screenshots.
-- Coordinates are percentages of the captured image; general notes may omit them.

CREATE TABLE IF NOT EXISTS preview_annotations (
  id TEXT PRIMARY KEY,
  capture_id TEXT NOT NULL REFERENCES preview_captures(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES preview_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  x_percent REAL CHECK (x_percent IS NULL OR (x_percent >= 0 AND x_percent <= 100)),
  y_percent REAL CHECK (y_percent IS NULL OR (y_percent >= 0 AND y_percent <= 100)),
  comment TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  author TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_preview_annotations_capture ON preview_annotations(capture_id, status);

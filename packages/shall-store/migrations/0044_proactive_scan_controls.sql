-- 0044_proactive_scan_controls — project-scoped manual run audit, persisted
-- schedule enabled/interval controls.
ALTER TABLE proactive_scan_runs ADD COLUMN project_id TEXT;

CREATE TABLE IF NOT EXISTS proactive_scan_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  interval_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

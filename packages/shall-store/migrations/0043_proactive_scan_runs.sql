-- 0043_proactive_scan_runs — background proactive scan audit/status.
CREATE TABLE IF NOT EXISTS proactive_scan_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  trigger_type TEXT NOT NULL DEFAULT 'scheduled',
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  resolved INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_proactive_scan_runs_time ON proactive_scan_runs(started_at);

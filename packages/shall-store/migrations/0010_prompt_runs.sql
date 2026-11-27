-- 0010: Prompt Center — durable prompt runs with a Claude Code-style action
-- stream. Each run is one user prompt against the active project; steps_json
-- is the ordered, human-readable action log rendered by the shell thread.
CREATE TABLE prompt_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  work_item_id TEXT REFERENCES work_items(id),
  prompt_text TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','blocked','waiting','cancelled')),
  steps_json TEXT NOT NULL DEFAULT '[]',
  output_text TEXT,
  provider TEXT,
  model TEXT,
  error TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT,
  completed_at TEXT
);
CREATE INDEX idx_prompt_runs_project ON prompt_runs(project_id, created_at);

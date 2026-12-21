-- 0034_preview_sessions — managed preview/computer-use session boundaries,
-- owner takeover/handover and append-only event history. This records control
-- state and authorization scope; it does not itself stream or automate UI.

CREATE TABLE IF NOT EXISTS preview_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  preview_kind TEXT NOT NULL CHECK (preview_kind IN ('browser','desktop','mobile_emulator','terminal','code_editor')),
  environment TEXT NOT NULL,
  authorized_application TEXT,
  authorized_profile TEXT,
  authorized_domains_json TEXT NOT NULL DEFAULT '[]',
  allowed_operations_json TEXT NOT NULL DEFAULT '[]',
  data_classification TEXT NOT NULL DEFAULT 'project_confidential'
    CHECK (data_classification IN ('project_internal','project_confidential','local_only')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','owner_control','paused','ended','revoked')),
  control_owner TEXT NOT NULL DEFAULT 'agent' CHECK (control_owner IN ('agent','owner')),
  agent_name TEXT,
  current_operation TEXT,
  started_by TEXT NOT NULL DEFAULT 'owner',
  last_activity_at TEXT NOT NULL,
  ended_at TEXT,
  ended_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_preview_sessions_project ON preview_sessions(project_id, status, preview_kind);

CREATE TABLE IF NOT EXISTS preview_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES preview_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('started','owner_takeover','returned_control','paused','resumed','instruction','ended','revoked')),
  actor TEXT NOT NULL DEFAULT 'owner',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS preview_events_no_update BEFORE UPDATE ON preview_events
BEGIN SELECT RAISE(ABORT, 'preview_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS preview_events_no_delete BEFORE DELETE ON preview_events
BEGIN SELECT RAISE(ABORT, 'preview_events is append-only'); END;
CREATE INDEX IF NOT EXISTS idx_preview_events_session ON preview_events(session_id, created_at);

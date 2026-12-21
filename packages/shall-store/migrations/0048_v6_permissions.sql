-- 0048_v6_permissions — V6 Auto/Manual/Full Admin Access grant lifecycle and
-- prompt audit binding. Only the owner-facing API creates grants; prompts bind
-- one scoped grant and the executor rechecks it.
CREATE TABLE IF NOT EXISTS permission_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('full_admin')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('task','conversation','session','mission','window','project_policy')),
  scope_id TEXT,
  ttl_seconds INTEGER NOT NULL CHECK (ttl_seconds >= 60 AND ttl_seconds <= 2592000),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_permission_grants_scope ON permission_grants(project_id, user_id, expires_at);

CREATE TABLE IF NOT EXISTS permission_events (
  id TEXT PRIMARY KEY,
  grant_id TEXT REFERENCES permission_grants(id) ON DELETE SET NULL,
  user_id TEXT,
  event_type TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_permission_events_time ON permission_events(created_at);

ALTER TABLE prompt_runs ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE prompt_runs ADD COLUMN permission_grant_id TEXT;
ALTER TABLE prompt_runs ADD COLUMN requested_model_id TEXT;

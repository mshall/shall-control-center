-- 0014_v3_product — V3.0 owner-facing product layer.
--
-- Additive only. prompt_runs remains the single authoritative queue/scheduler
-- record; these tables add conversations, named backlogs, verified scope
-- progress, owner action items and browser remote sessions.

CREATE TABLE IF NOT EXISTS backlogs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope_type TEXT NOT NULL DEFAULT 'workspace'
    CHECK (scope_type IN ('owner','workspace','project','repository','team','agent','initiative','custom')),
  scope_id TEXT,
  description TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_backlogs_scope ON backlogs(scope_type, scope_id, position);

INSERT OR IGNORE INTO backlogs (id, name, scope_type, scope_id, description, position)
VALUES ('bl_general', 'General', 'workspace', 'w_shall', 'Default backlog for owner instructions', 0);

ALTER TABLE prompt_runs ADD COLUMN backlog_id TEXT REFERENCES backlogs(id);
ALTER TABLE prompt_runs ADD COLUMN conversation_id TEXT;
ALTER TABLE prompt_runs ADD COLUMN parent_prompt_id TEXT REFERENCES prompt_runs(id);
ALTER TABLE prompt_runs ADD COLUMN scheduled_for TEXT;
ALTER TABLE prompt_runs ADD COLUMN title TEXT;
ALTER TABLE prompt_runs ADD COLUMN dependencies_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE prompt_runs ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE prompt_runs ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

UPDATE prompt_runs SET backlog_id = 'bl_general' WHERE backlog_id IS NULL;

UPDATE prompt_runs
SET conversation_id = (
  SELECT ec.conversation_id FROM execution_contexts ec
  WHERE ec.prompt_run_id = prompt_runs.id
  ORDER BY ec.created_at ASC LIMIT 1
)
WHERE conversation_id IS NULL;

UPDATE prompt_runs SET conversation_id = 'conv_' || id WHERE conversation_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_prompt_runs_backlog ON prompt_runs(backlog_id, position, created_at);
CREATE INDEX IF NOT EXISTS idx_prompt_runs_conversation ON prompt_runs(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_prompt_runs_parent ON prompt_runs(parent_prompt_id);
CREATE INDEX IF NOT EXISTS idx_prompt_runs_schedule ON prompt_runs(scheduled_for);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL DEFAULT 'New chat',
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  folder TEXT,
  temporary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_message_at TEXT,
  last_read_at TEXT,
  deleted_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id, archived, pinned, updated_at);

INSERT OR IGNORE INTO conversations (id, project_id, title, created_at, updated_at, last_message_at)
SELECT conversation_id, project_id, 'Conversation',
       MIN(created_at), MAX(COALESCE(updated_at, created_at)), MAX(COALESCE(updated_at, created_at))
FROM prompt_runs
WHERE conversation_id IS NOT NULL
GROUP BY conversation_id, project_id;

CREATE TABLE IF NOT EXISTS prompt_revisions (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompt_runs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT,
  prompt_text TEXT NOT NULL,
  changed_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_prompt_revisions_prompt ON prompt_revisions(prompt_id, version);

CREATE TABLE IF NOT EXISTS acceptance_criteria (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompt_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id),
  criterion TEXT NOT NULL,
  why_it_matters TEXT,
  weight REAL NOT NULL CHECK (weight > 0),
  baseline_weight REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','in_progress','verified','failed','blocked')),
  evidence TEXT,
  verified_by TEXT,
  verified_at TEXT,
  scope_state TEXT NOT NULL DEFAULT 'current'
    CHECK (scope_state IN ('current','added','removed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_acceptance_criteria_prompt ON acceptance_criteria(prompt_id, scope_state);

CREATE TABLE IF NOT EXISTS progress_scope_events (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompt_runs(id) ON DELETE CASCADE,
  criterion_id TEXT REFERENCES acceptance_criteria(id),
  kind TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_progress_scope_events_prompt ON progress_scope_events(prompt_id, created_at);

CREATE TABLE IF NOT EXISTS action_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  prompt_id TEXT REFERENCES prompt_runs(id),
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'decision',
  detail TEXT,
  requested_by TEXT,
  options_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','resolved','rejected','deferred','expired')),
  requires_reauthentication INTEGER NOT NULL DEFAULT 0,
  resolution_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_action_items_project ON action_items(project_id, status, created_at);

CREATE TABLE IF NOT EXISTS remote_sessions (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  token_hash TEXT NOT NULL UNIQUE,
  permission_profile TEXT NOT NULL DEFAULT 'operator'
    CHECK (permission_profile IN ('viewer','operator','reviewer','owner')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_remote_sessions_device ON remote_sessions(device_id, expires_at);

ALTER TABLE pairing_tokens ADD COLUMN permission_profile TEXT NOT NULL DEFAULT 'operator'
  CHECK (permission_profile IN ('viewer','operator','reviewer','owner'));

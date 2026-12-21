-- 0011_safe_execution — explicit execution context, durable prompt leases,
-- cooperative cancellation and isolated worktrees.
--
-- The migration is additive. Existing prompt runs keep their project_id and
-- default to mode='ask' and are not replayed automatically.

ALTER TABLE prompt_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'ask';
ALTER TABLE prompt_runs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE prompt_runs ADD COLUMN cancel_reason TEXT;
ALTER TABLE prompt_runs ADD COLUMN lease_owner TEXT;
ALTER TABLE prompt_runs ADD COLUMN lease_expires_at TEXT;
ALTER TABLE prompt_runs ADD COLUMN heartbeat_at TEXT;
ALTER TABLE prompt_runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE prompt_runs ADD COLUMN context_json TEXT;
ALTER TABLE prompt_runs ADD COLUMN role TEXT;
ALTER TABLE prompt_runs ADD COLUMN requested_role TEXT;
ALTER TABLE prompt_runs ADD COLUMN capacity_json TEXT;
ALTER TABLE prompt_runs ADD COLUMN updated_at TEXT;
ALTER TABLE projects ADD COLUMN queue_last_dispatched_at TEXT;
ALTER TABLE attachments ADD COLUMN prompt_run_id TEXT REFERENCES prompt_runs(id);

CREATE INDEX IF NOT EXISTS idx_attachments_prompt_run ON attachments(prompt_run_id);

CREATE INDEX IF NOT EXISTS idx_prompt_runs_queue
  ON prompt_runs(status, cancel_requested, created_at);
CREATE INDEX IF NOT EXISTS idx_prompt_runs_lease
  ON prompt_runs(status, lease_expires_at);

CREATE TABLE IF NOT EXISTS execution_contexts (
  id TEXT PRIMARY KEY,
  prompt_run_id TEXT REFERENCES prompt_runs(id),
  work_item_id TEXT REFERENCES work_items(id),
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  repository_id TEXT REFERENCES repositories(id),
  worktree_id TEXT,
  branch TEXT,
  session_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  agent_id TEXT,
  execution_id TEXT NOT NULL UNIQUE,
  initiating_user_id TEXT NOT NULL REFERENCES users(id),
  permission_profile TEXT NOT NULL,
  environment TEXT NOT NULL,
  execution_policy_json TEXT NOT NULL DEFAULT '{}',
  context_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_execution_contexts_project
  ON execution_contexts(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_execution_contexts_run
  ON execution_contexts(prompt_run_id);

CREATE TABLE IF NOT EXISTS worktrees (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  path TEXT NOT NULL UNIQUE,
  branch TEXT,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','released','abandoned')),
  created_by_agent_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  released_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_worktrees_repository
  ON worktrees(repository_id, state);

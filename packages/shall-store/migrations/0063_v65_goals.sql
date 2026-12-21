-- 0063_v65_goals — V6.5 §4 first-class prompt Goals (owner prefix: v65_goals).
--
-- Additive only. A prompt goal is the first-class captured intent behind prompts: a
-- stable id, an owner and workspace (optional project + mission links), immutable
-- content revisions, measurable acceptance criteria backed by append-only evidence and
-- verification verdicts, dependencies, checkpoints, approvals, a budget ledger, prompt
-- attachments and an append-only audit trail.
--
-- Lifecycle state lives in goals.state. Paused / cancelled / archived / deleted are NOT
-- completion: only state = 'completed' (set by GoalService.complete after every
-- criterion is verified and every required checkpoint is met) counts as done.
--
-- Immutability: revisions, evidence, verification verdicts, checkpoint met events,
-- approvals, accepted results, the usage ledger and audit events are append-only.
-- Triggers reject UPDATE/DELETE so accepted evidence cannot be rewritten. Deletion is a
-- soft delete (see GoalService.delete): rows, revisions and evidence are preserved.
--
-- Every statement is IF NOT EXISTS so re-running this file is a no-op. No existing
-- table is altered, copied or rewritten.

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  mission_id TEXT REFERENCES objectives(id) ON DELETE RESTRICT,
  current_revision INTEGER NOT NULL DEFAULT 1 CHECK (current_revision >= 1),
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN
    ('draft','active','pausing','paused','waiting','blocked','needs_action','verifying','completed','cancelled','archived','deleted')),
  state_reason TEXT,
  dispatch_frozen INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_frozen IN (0, 1)),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  deadline_at TEXT,
  budget_limit_usd REAL NOT NULL DEFAULT 0 CHECK (budget_limit_usd >= 0),
  budget_spent_usd REAL NOT NULL DEFAULT 0 CHECK (budget_spent_usd >= 0),
  max_rounds INTEGER NOT NULL DEFAULT 25 CHECK (max_rounds >= 1 AND max_rounds <= 500),
  rounds_used INTEGER NOT NULL DEFAULT 0 CHECK (rounds_used >= 0),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  pausing_at TEXT,
  paused_at TEXT,
  resumed_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  archived_at TEXT,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users(id),
  delete_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_goals_workspace_state ON goals(workspace_id, state);
CREATE INDEX IF NOT EXISTS idx_goals_owner_state ON goals(owner_user_id, state);
CREATE INDEX IF NOT EXISTS idx_goals_project ON goals(project_id);
CREATE INDEX IF NOT EXISTS idx_goals_mission ON goals(mission_id);
CREATE INDEX IF NOT EXISTS idx_goals_updated ON goals(updated_at);
CREATE INDEX IF NOT EXISTS idx_goals_deleted ON goals(deleted_at);

-- Immutable revisions. Each row is the canonical JSON content of one revision plus its
-- SHA-256 hash and the previous revision hash (hash chain). Only the service inserts.
CREATE TABLE IF NOT EXISTS goal_revisions (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version >= 1),
  prev_hash TEXT,
  content_json TEXT NOT NULL CHECK (json_valid(content_json)),
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
  change_summary TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE (goal_id, version)
);
CREATE INDEX IF NOT EXISTS idx_goal_revisions_goal ON goal_revisions(goal_id, version);
CREATE INDEX IF NOT EXISTS idx_goal_revisions_hash ON goal_revisions(goal_id, content_hash);

-- Projection of the current revision's dependencies for lookups / resume validation.
CREATE TABLE IF NOT EXISTS goal_dependencies (
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  depends_on_goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (goal_id, depends_on_goal_id),
  CHECK (goal_id <> depends_on_goal_id)
);
CREATE INDEX IF NOT EXISTS idx_goal_dependencies_predecessor ON goal_dependencies(depends_on_goal_id);

-- Append-only evidence attached to a goal (optionally to one criterion and its exact
-- content hash, so a rewritten criterion can never inherit stale evidence).
CREATE TABLE IF NOT EXISTS goal_evidence (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  criterion_id TEXT,
  criterion_hash TEXT,
  kind TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('link','file','commit','test','output','manual','artifact')),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  locator TEXT,
  summary TEXT,
  digest TEXT,
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK ((criterion_id IS NULL) = (criterion_hash IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_goal_evidence_goal ON goal_evidence(goal_id, created_at);
CREATE INDEX IF NOT EXISTS idx_goal_evidence_criterion ON goal_evidence(goal_id, criterion_id);

-- Append-only verification verdicts. A criterion counts as verified only while the
-- latest verdict for its CURRENT content hash is 'verified'.
CREATE TABLE IF NOT EXISTS goal_verifications (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  criterion_id TEXT NOT NULL,
  criterion_hash TEXT NOT NULL CHECK (length(criterion_hash) = 64),
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  verdict TEXT NOT NULL CHECK (verdict IN ('verified','rejected')),
  evidence_id TEXT NOT NULL REFERENCES goal_evidence(id) ON DELETE RESTRICT,
  verified_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_verifications_criterion ON goal_verifications(goal_id, criterion_id, criterion_hash, created_at);

-- Append-only checkpoint met records bound to the checkpoint definition hash. Editing
-- or removing a checkpoint in a later revision invalidates its met status.
CREATE TABLE IF NOT EXISTS goal_checkpoint_events (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  checkpoint_id TEXT NOT NULL,
  checkpoint_hash TEXT NOT NULL CHECK (length(checkpoint_hash) = 64),
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  evidence_id TEXT REFERENCES goal_evidence(id) ON DELETE RESTRICT,
  note TEXT,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_checkpoint_events_checkpoint ON goal_checkpoint_events(goal_id, checkpoint_id, checkpoint_hash, created_at);

-- Append-only approval decisions bound to one exact revision hash (any revision
-- invalidates earlier approvals).
CREATE TABLE IF NOT EXISTS goal_approvals (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  revision_hash TEXT NOT NULL CHECK (length(revision_hash) = 64),
  scope TEXT NOT NULL CHECK (scope IN ('dispatch','resume','complete')),
  approver_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_approvals_goal_scope ON goal_approvals(goal_id, scope, revision_hash, created_at);

-- Accepted results are the resume idempotency ledger: once a result key is accepted it
-- is never dispatched again for the same goal.
CREATE TABLE IF NOT EXISTS goal_accepted_results (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  result_key TEXT NOT NULL CHECK (length(trim(result_key)) > 0),
  summary TEXT,
  evidence_id TEXT REFERENCES goal_evidence(id) ON DELETE RESTRICT,
  accepted_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  accepted_at TEXT NOT NULL,
  UNIQUE (goal_id, result_key)
);

-- Append-only budget usage ledger; goals.budget_spent_usd is its projection.
CREATE TABLE IF NOT EXISTS goal_usage (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  amount_usd REAL NOT NULL CHECK (amount_usd > 0),
  note TEXT,
  idempotency_key TEXT,
  recorded_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE (goal_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_goal_usage_goal ON goal_usage(goal_id, created_at);

-- Append-only goal audit trail (mirrored into audit_events with action goal.<type>).
CREATE TABLE IF NOT EXISTS goal_events (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  revision_number INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_events_goal ON goal_events(goal_id, created_at);

-- Prompt/conversation attachment. Detach closes the row; the attachment and goal stay
-- for audit. Deleting a goal detaches its active attachments and keeps the rows.
CREATE TABLE IF NOT EXISTS goal_attachments (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  prompt_run_id TEXT REFERENCES prompt_runs(id) ON DELETE RESTRICT,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE RESTRICT,
  attached_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  attached_at TEXT NOT NULL,
  detached_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  detached_at TEXT,
  detach_reason TEXT,
  CHECK (prompt_run_id IS NOT NULL OR conversation_id IS NOT NULL),
  CHECK ((detached_at IS NULL) = (detached_by IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_goal_attachments_goal ON goal_attachments(goal_id, attached_at);
CREATE INDEX IF NOT EXISTS idx_goal_attachments_prompt ON goal_attachments(prompt_run_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_attachments_active_prompt
  ON goal_attachments(goal_id, prompt_run_id) WHERE detached_at IS NULL AND prompt_run_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_attachments_active_conversation
  ON goal_attachments(goal_id, conversation_id) WHERE detached_at IS NULL AND conversation_id IS NOT NULL;

-- Append-only enforcement: history and evidence cannot be rewritten or deleted.
CREATE TRIGGER IF NOT EXISTS trg_goal_revisions_no_update BEFORE UPDATE ON goal_revisions
BEGIN SELECT RAISE(ABORT, 'goal_revisions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_revisions_no_delete BEFORE DELETE ON goal_revisions
BEGIN SELECT RAISE(ABORT, 'goal_revisions is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_evidence_no_update BEFORE UPDATE ON goal_evidence
BEGIN SELECT RAISE(ABORT, 'goal_evidence is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_evidence_no_delete BEFORE DELETE ON goal_evidence
BEGIN SELECT RAISE(ABORT, 'goal_evidence is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_verifications_no_update BEFORE UPDATE ON goal_verifications
BEGIN SELECT RAISE(ABORT, 'goal_verifications is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_verifications_no_delete BEFORE DELETE ON goal_verifications
BEGIN SELECT RAISE(ABORT, 'goal_verifications is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_checkpoint_events_no_update BEFORE UPDATE ON goal_checkpoint_events
BEGIN SELECT RAISE(ABORT, 'goal_checkpoint_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_checkpoint_events_no_delete BEFORE DELETE ON goal_checkpoint_events
BEGIN SELECT RAISE(ABORT, 'goal_checkpoint_events is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_approvals_no_update BEFORE UPDATE ON goal_approvals
BEGIN SELECT RAISE(ABORT, 'goal_approvals is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_approvals_no_delete BEFORE DELETE ON goal_approvals
BEGIN SELECT RAISE(ABORT, 'goal_approvals is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_accepted_results_no_update BEFORE UPDATE ON goal_accepted_results
BEGIN SELECT RAISE(ABORT, 'goal_accepted_results is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_accepted_results_no_delete BEFORE DELETE ON goal_accepted_results
BEGIN SELECT RAISE(ABORT, 'goal_accepted_results is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_usage_no_update BEFORE UPDATE ON goal_usage
BEGIN SELECT RAISE(ABORT, 'goal_usage is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_usage_no_delete BEFORE DELETE ON goal_usage
BEGIN SELECT RAISE(ABORT, 'goal_usage is append-only'); END;

CREATE TRIGGER IF NOT EXISTS trg_goal_events_no_update BEFORE UPDATE ON goal_events
BEGIN SELECT RAISE(ABORT, 'goal_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_goal_events_no_delete BEFORE DELETE ON goal_events
BEGIN SELECT RAISE(ABORT, 'goal_events is append-only'); END;

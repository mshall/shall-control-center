-- 0067_v66_schedules — V6.6 B1 persistent schedules, occurrences and run ledger
-- (owner prefix: v66 schedules).
--
-- Additive only: new tables, indexes and triggers. No existing table is altered,
-- copied or rewritten. Every statement is IF NOT EXISTS so re-running this file is
-- a no-op.
--
-- A schedule is a durable rule (timezone + recurrence + quiet hours + policies),
-- owned by one user, scoped to one workspace and optionally one project. It is
-- NEVER an executor: this migration and packages/shall-product/src/schedules.js
-- only persist the schedule, its occurrences and its run ledger. No external
-- write, prompt, provider call or adapter invocation happens here. A future
-- executor must claim a queued schedule_runs row by its unique idempotency key
-- and must honour requires_approval for external_write actions.
--
-- Safety semantics enforced by the service (defence in depth in SQL):
--   * action_safety = 'external_write' cannot use overlap_policy = 'replace'.
--   * unique occurrence ids: deterministic occurrenceIdFor(scheduleId, nominalAt)
--     plus UNIQUE (schedule_id, nominal_at).
--   * run idempotency: UNIQUE idempotency_key and UNIQUE (occurrence_id, attempt).
--   * soft delete only: schedules rows are never deleted; ledger rows are never
--     deleted (DELETE triggers abort). History is append-only.
--   * ownership/workspace/project/created identity is immutable after INSERT.
--
-- Ledger status model:
--   occurrence: pending -> queued -> running -> succeeded | failed
--               pending -> skipped (owner) | missed | expired | cancelled
--               pending -> skipped_overlap | superseded (overlap policy)
--               failed -> queued (failure policy retry, new run attempt)
--   run:        queued -> running -> succeeded | failed | cancelled
-- A queued or running occurrence is "open" for overlap policy purposes.
-- completed_at is required for every terminal occurrence status; finished_at is
-- required for every terminal run status.

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  instructions TEXT,
  timezone TEXT NOT NULL CHECK (length(trim(timezone)) > 0),
  recurrence_json TEXT NOT NULL CHECK (
    json_valid(recurrence_json) AND json_type(recurrence_json) = 'object'
  ),
  starts_at TEXT NOT NULL,
  expires_at TEXT,
  quiet_hours_json TEXT CHECK (
    quiet_hours_json IS NULL
    OR (json_valid(quiet_hours_json) AND json_type(quiet_hours_json) = 'object')
  ),
  action_safety TEXT NOT NULL DEFAULT 'safe' CHECK (action_safety IN ('safe', 'external_write')),
  overlap_policy TEXT NOT NULL DEFAULT 'skip' CHECK (overlap_policy IN ('skip', 'queue', 'replace')),
  failure_policy TEXT NOT NULL DEFAULT 'retry' CHECK (failure_policy IN ('retry', 'pause', 'skip')),
  failure_max_retries INTEGER NOT NULL DEFAULT 1 CHECK (failure_max_retries BETWEEN 0 AND 10),
  missed_run_policy TEXT NOT NULL DEFAULT 'catch_up_once' CHECK (missed_run_policy IN ('catch_up_once', 'skip')),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused')),
  paused_at TEXT,
  paused_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  pause_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  request_key TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  CHECK (deleted_at IS NULL OR deleted_by IS NOT NULL),
  CHECK (state = 'active' OR paused_at IS NOT NULL),
  CHECK (expires_at IS NULL OR expires_at > starts_at),
  CHECK (action_safety <> 'external_write' OR overlap_policy <> 'replace')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_schedules_owner_request_key
  ON schedules(owner_user_id, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_schedules_owner ON schedules(owner_user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_schedules_workspace ON schedules(workspace_id, state);
CREATE INDEX IF NOT EXISTS idx_schedules_project ON schedules(project_id, state);
CREATE INDEX IF NOT EXISTS idx_schedules_state ON schedules(state, updated_at);
CREATE INDEX IF NOT EXISTS idx_schedules_deleted ON schedules(deleted_at);

-- One row per nominal occurrence. The id is deterministic (occurrenceIdFor):
-- an idempotent re-computation never creates a second occurrence for the same
-- schedule and nominal instant. `nominal_at` is the recurrence-grid instant;
-- `scheduled_for` is the effective instant after quiet hours have deferred it.
CREATE TABLE IF NOT EXISTS schedule_occurrences (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE RESTRICT,
  nominal_at TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'queued', 'running', 'succeeded', 'failed', 'skipped',
    'missed', 'expired', 'superseded', 'skipped_overlap', 'cancelled'
  )),
  catch_up INTEGER NOT NULL DEFAULT 0 CHECK (catch_up IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (schedule_id, nominal_at),
  CHECK (status IN ('pending', 'queued', 'running') OR completed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_due
  ON schedule_occurrences(schedule_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_nominal
  ON schedule_occurrences(schedule_id, nominal_at);
CREATE INDEX IF NOT EXISTS idx_schedule_occurrences_status
  ON schedule_occurrences(status, scheduled_for);

-- Attempt ledger. A queued row is the ONLY integration point a future executor
-- may consume. requires_approval = 1 means the action was classified
-- external_write: the executor must not perform it without an explicit owner
-- approval. This slice never consumes or executes any run.
CREATE TABLE IF NOT EXISTS schedule_runs (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE RESTRICT,
  occurrence_id TEXT NOT NULL REFERENCES schedule_occurrences(id) ON DELETE RESTRICT,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(trim(idempotency_key)) > 0),
  catch_up INTEGER NOT NULL DEFAULT 0 CHECK (catch_up IN (0, 1)),
  requires_approval INTEGER NOT NULL DEFAULT 0 CHECK (requires_approval IN (0, 1)),
  queued_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  error TEXT,
  UNIQUE (occurrence_id, attempt),
  CHECK (status IN ('queued', 'running') OR finished_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule ON schedule_runs(schedule_id, queued_at);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_occurrence ON schedule_runs(occurrence_id, attempt);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_status ON schedule_runs(status, queued_at);

-- Append-only schedule audit trail, mirrored into audit_events with action
-- schedule.<type>. History survives soft delete and rule edits.
CREATE TABLE IF NOT EXISTS schedule_events (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE RESTRICT,
  occurrence_id TEXT REFERENCES schedule_occurrences(id) ON DELETE RESTRICT,
  run_id TEXT REFERENCES schedule_runs(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (length(trim(type)) > 0),
  actor_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedule_events_schedule ON schedule_events(schedule_id, created_at);
CREATE INDEX IF NOT EXISTS idx_schedule_events_occurrence ON schedule_events(occurrence_id, created_at);
CREATE INDEX IF NOT EXISTS idx_schedule_events_type ON schedule_events(type, created_at);

-- Ownership is immutable after INSERT: a schedule can never be moved to another
-- owner, tenant, workspace or project, and its creation identity cannot be
-- rewritten. State, rule, policy and soft-delete columns remain updatable.
CREATE TRIGGER IF NOT EXISTS trg_schedules_identity_immutable
BEFORE UPDATE OF owner_user_id, tenant_id, workspace_id, project_id, created_by, created_at ON schedules
WHEN NEW.owner_user_id IS NOT OLD.owner_user_id
  OR NEW.tenant_id IS NOT OLD.tenant_id
  OR NEW.workspace_id IS NOT OLD.workspace_id
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'schedules ownership and creation identity are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_schedules_no_delete
BEFORE DELETE ON schedules
BEGIN
  SELECT RAISE(ABORT, 'schedules is soft-delete only');
END;

-- Occurrence identity is immutable; status/timestamps are the mutable ledger
-- columns. Rows are never deleted.
CREATE TRIGGER IF NOT EXISTS trg_schedule_occurrences_identity_immutable
BEFORE UPDATE OF id, schedule_id, nominal_at, created_at ON schedule_occurrences
WHEN NEW.id IS NOT OLD.id
  OR NEW.schedule_id IS NOT OLD.schedule_id
  OR NEW.nominal_at IS NOT OLD.nominal_at
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'schedule_occurrences identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_schedule_occurrences_no_delete
BEFORE DELETE ON schedule_occurrences
BEGIN
  SELECT RAISE(ABORT, 'schedule_occurrences is append-only (no delete)');
END;

-- Run identity is immutable; only status/timestamps/error may change.
CREATE TRIGGER IF NOT EXISTS trg_schedule_runs_identity_immutable
BEFORE UPDATE OF id, schedule_id, occurrence_id, attempt, idempotency_key, queued_at ON schedule_runs
WHEN NEW.id IS NOT OLD.id
  OR NEW.schedule_id IS NOT OLD.schedule_id
  OR NEW.occurrence_id IS NOT OLD.occurrence_id
  OR NEW.attempt IS NOT OLD.attempt
  OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.queued_at IS NOT OLD.queued_at
BEGIN
  SELECT RAISE(ABORT, 'schedule_runs identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_schedule_runs_no_delete
BEFORE DELETE ON schedule_runs
BEGIN
  SELECT RAISE(ABORT, 'schedule_runs is append-only (no delete)');
END;

CREATE TRIGGER IF NOT EXISTS trg_schedule_events_no_update
BEFORE UPDATE ON schedule_events
BEGIN
  SELECT RAISE(ABORT, 'schedule_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_schedule_events_no_delete
BEFORE DELETE ON schedule_events
BEGIN
  SELECT RAISE(ABORT, 'schedule_events is append-only');
END;

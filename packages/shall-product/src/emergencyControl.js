// V6.4 §11 / O04 — scoped emergency controls over the EXISTING execution stores.
//
// This module adds no scheduler, no queue and no second task store. It integrates with
// the canonical tables that already dispatch work:
//   * prompt_runs  — queued/running prompt jobs and their dispatch lease columns
//   * goals        — state + dispatch_frozen + goal checkpoint events
//   * task_leases  — device execution leases with monotonic fencing tokens
//   * compute_leases — authorized engineering-worker leases
//   * checkpoints  — preserved, never rewritten
//   * spending_authorizations / spending_policies — paid categories C–F
//   * remote_sessions / pairing_tokens — remote access credentials
//
// The seven controls:
//   stop_current_task, stop_agent, pause_workspace, pause_all_authorized_jobs,
//   stop_paid_operations, revoke_remote_access, stop_all_managed_execution
//
// Core guarantees (all enforced inside ONE SQLite transaction, BEGIN IMMEDIATE):
//   1. The dispatch freeze is written BEFORE any cancellation. The freeze is enforced
//      in the database itself (triggers on prompt_runs / goals / task_leases /
//      compute_leases) so an unmodified DurablePromptScheduler cannot claim new work
//      while a stop is active — even if the process that requested the stop crashed.
//   2. Every stop is first `requested`; it becomes `confirmed` only when every
//      in-flight prompt run has either reached a terminal state in the DB or an
//      in-flight acknowledgement was recorded. Confirm/reconcile is explicit.
//   3. Checkpoints are snapshotted (ids recorded as targets) and never modified.
//   4. Effects that resume can never undo are recorded with irreversible=1 and a
//      `reversal` requirement in the irreversible-effects report.
//   5. Resume is explicit, authorized, and only lifts the freeze. It never restarts
//      cancelled work, never un-fences a lease, never re-issues a revoked credential
//      or spending authorization, and leaves paused goals paused for GoalsService.resume.
//   6. Scopes: account | workspace | project | agent (task for Stop Current Task).
//      Authorization comes from the DB-derived PrincipalAuthorizationService context.
//      Cross-owner / cross-tenant targets are rejected before anything is written.
//
// Runtime schema (new prefix `emergency_*`) is created idempotently by this module
// because this workstream's exclusive file scope forbids editing an existing migration.
// Tables and triggers are additive only; no existing table is altered.

import { randomBytes, randomUUID } from 'node:crypto';
import {
  PrincipalAuthorizationService,
  PrincipalAuthorizationError,
} from './principalAuthorization.js';

export class EmergencyControlError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'EmergencyControlError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => {
  throw new EmergencyControlError(code, message, status, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const parseJson = (value, fallback) => {
  if (value == null) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};
const placeholders = (count) => Array.from({ length: count }, () => '?').join(', ');
// ---------------------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------------------

export const EMERGENCY_CONTROLS = Object.freeze({
  STOP_CURRENT_TASK: 'stop_current_task',
  STOP_AGENT: 'stop_agent',
  PAUSE_WORKSPACE: 'pause_workspace',
  PAUSE_ALL_AUTHORIZED_JOBS: 'pause_all_authorized_jobs',
  STOP_PAID_OPERATIONS: 'stop_paid_operations',
  REVOKE_REMOTE_ACCESS: 'revoke_remote_access',
  STOP_ALL_MANAGED_EXECUTION: 'stop_all_managed_execution',
});

export const EMERGENCY_CONTROL_LABELS = Object.freeze({
  stop_current_task: 'Stop Current Task',
  stop_agent: 'Stop Agent',
  pause_workspace: 'Pause Workspace',
  pause_all_authorized_jobs: 'Pause All Authorized Jobs',
  stop_paid_operations: 'Stop Paid Operations',
  revoke_remote_access: 'Revoke Remote Access',
  stop_all_managed_execution: 'Stop All Managed Execution',
});

export const EMERGENCY_SCOPE_TYPES = Object.freeze(['account', 'workspace', 'project', 'agent', 'task']);
export const EMERGENCY_STOP_STATUS = Object.freeze({
  REQUESTED: 'requested',
  CONFIRMED: 'confirmed',
  RESUMED: 'resumed',
});

/** Scope types each control accepts. Enforced before any DB write. */
export const EMERGENCY_CONTROL_SCOPES = Object.freeze({
  stop_current_task: Object.freeze(['task']),
  stop_agent: Object.freeze(['agent']),
  pause_workspace: Object.freeze(['workspace']),
  pause_all_authorized_jobs: Object.freeze(['account']),
  stop_paid_operations: Object.freeze(['account', 'workspace', 'project', 'agent']),
  revoke_remote_access: Object.freeze(['account', 'workspace', 'project', 'agent']),
  stop_all_managed_execution: Object.freeze(['account', 'workspace', 'project', 'agent']),
});

const PAUSE_CONTROLS = new Set([
  EMERGENCY_CONTROLS.PAUSE_WORKSPACE,
  EMERGENCY_CONTROLS.PAUSE_ALL_AUTHORIZED_JOBS,
]);

const PAID_CATEGORIES = new Set(['C', 'D', 'E', 'F']);

/**
 * The paid-operation marker contract for prompt_runs.metadata_json.
 * A prompt run is a paid operation when its metadata has paid=true (or 1/'true')
 * or category / executionCategory / costCategory in C–F.
 */
export function isPaidPromptRun(row) {
  const meta = parseJson(row?.metadata_json, {});
  if (!isRecord(meta)) return false;
  if (meta.paid === true || meta.paid === 1 || meta.paid === 'true') return true;
  for (const key of ['category', 'executionCategory', 'costCategory']) {
    if (PAID_CATEGORIES.has(String(meta[key] ?? '').trim().toUpperCase())) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------
// Runtime schema (idempotent; embedded because this workstream owns NEW files only)
// ---------------------------------------------------------------------------------------

const PROMPT_FREEZE_MATCH = `
  EXISTS (
    SELECT 1 FROM emergency_stops s
    JOIN emergency_freeze_scopes f ON f.stop_id = s.id
    WHERE s.status IN ('requested','confirmed')
      AND (
        s.freeze_mode = 'all'
        OR COALESCE(json_extract(NEW.metadata_json, '$.paid'), 0) IN (1, 'true')
        OR upper(COALESCE(json_extract(NEW.metadata_json, '$.category'),
                          json_extract(NEW.metadata_json, '$.executionCategory'), '')) IN ('C','D','E','F')
        OR upper(COALESCE(json_extract(NEW.metadata_json, '$.costCategory'), '')) IN ('C','D','E','F')
      )
      AND (
        (f.scope_kind = 'project' AND f.scope_id = NEW.project_id)
        OR (f.scope_kind = 'workspace'
            AND f.scope_id = (SELECT p.workspace_id FROM projects p WHERE p.id = NEW.project_id))
        OR (f.scope_kind = 'task'
            AND (f.scope_id = NEW.id OR (NEW.work_item_id IS NOT NULL AND f.scope_id = NEW.work_item_id)))
        OR (f.scope_kind = 'agent' AND (
          COALESCE(json_extract(NEW.context_json, '$.agentId'),
                   json_extract(NEW.metadata_json, '$.agentId')) = f.scope_id
          OR EXISTS (
            SELECT 1 FROM agent_assignments aa
            WHERE aa.agent_id = f.scope_id AND aa.status = 'assigned'
              AND (aa.task_ref = NEW.id
                   OR (NEW.work_item_id IS NOT NULL AND aa.task_ref = NEW.work_item_id))
          )
        ))
      )
  )`;

const GOAL_FREEZE_MATCH = `
  EXISTS (
    SELECT 1 FROM emergency_stops s
    JOIN emergency_freeze_scopes f ON f.stop_id = s.id
    WHERE s.status IN ('requested','confirmed')
      AND (s.freeze_mode = 'all' OR (s.freeze_mode = 'paid_only' AND NEW.budget_limit_usd > 0))
      AND (
        (f.scope_kind = 'workspace' AND f.scope_id = NEW.workspace_id)
        OR (f.scope_kind = 'project' AND NEW.project_id IS NOT NULL AND f.scope_id = NEW.project_id)
        OR (f.scope_kind = 'task' AND f.scope_id = NEW.id)
        OR (f.scope_kind = 'agent' AND EXISTS (
          SELECT 1 FROM goal_attachments ga
          JOIN prompt_runs pr ON pr.id = ga.prompt_run_id
          WHERE ga.goal_id = NEW.id AND ga.detached_at IS NULL
            AND COALESCE(json_extract(pr.context_json, '$.agentId'),
                         json_extract(pr.metadata_json, '$.agentId')) = f.scope_id
        ))
      )
  )`;

const EMERGENCY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS emergency_stops (
  id TEXT PRIMARY KEY,
  control TEXT NOT NULL CHECK (control IN (
    'stop_current_task','stop_agent','pause_workspace','pause_all_authorized_jobs',
    'stop_paid_operations','revoke_remote_access','stop_all_managed_execution')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('account','workspace','project','agent','task')),
  scope_id TEXT NOT NULL CHECK (length(trim(scope_id)) > 0),
  tenant_id TEXT NOT NULL,
  actor_account_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','confirmed','resumed')),
  freeze_mode TEXT NOT NULL DEFAULT 'all' CHECK (freeze_mode IN ('all','paid_only')),
  resumable INTEGER NOT NULL DEFAULT 1 CHECK (resumable IN (0,1)),
  idempotency_key TEXT,
  requested_at TEXT NOT NULL,
  confirmed_at TEXT,
  resumed_at TEXT,
  resumed_by_account_id TEXT,
  resumed_by_user_id TEXT,
  resume_reason TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE (actor_account_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_emergency_stops_scope
  ON emergency_stops(scope_type, scope_id, status);
CREATE INDEX IF NOT EXISTS idx_emergency_stops_status
  ON emergency_stops(status, requested_at);

CREATE TABLE IF NOT EXISTS emergency_freeze_scopes (
  stop_id TEXT NOT NULL REFERENCES emergency_stops(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('workspace','project','agent','task')),
  scope_id TEXT NOT NULL,
  PRIMARY KEY (stop_id, scope_kind, scope_id)
);
CREATE INDEX IF NOT EXISTS idx_emergency_freeze_scopes_target
  ON emergency_freeze_scopes(scope_kind, scope_id);

CREATE TABLE IF NOT EXISTS emergency_stop_targets (
  stop_id TEXT NOT NULL REFERENCES emergency_stops(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  effect TEXT NOT NULL,
  irreversible INTEGER NOT NULL DEFAULT 0 CHECK (irreversible IN (0,1)),
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  PRIMARY KEY (stop_id, kind, target_id, effect)
);
CREATE INDEX IF NOT EXISTS idx_emergency_stop_targets_target
  ON emergency_stop_targets(kind, target_id);
CREATE INDEX IF NOT EXISTS idx_emergency_stop_targets_stop
  ON emergency_stop_targets(stop_id);

CREATE TABLE IF NOT EXISTS emergency_stop_events (
  id TEXT PRIMARY KEY,
  stop_id TEXT NOT NULL REFERENCES emergency_stops(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  event TEXT NOT NULL,
  actor_account_id TEXT,
  actor_user_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE (stop_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_emergency_stop_events_stop
  ON emergency_stop_events(stop_id, seq);

CREATE TRIGGER IF NOT EXISTS trg_emergency_stop_events_no_update
BEFORE UPDATE ON emergency_stop_events
BEGIN SELECT RAISE(ABORT, 'emergency_stop_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_emergency_stop_events_no_delete
BEFORE DELETE ON emergency_stop_events
BEGIN SELECT RAISE(ABORT, 'emergency_stop_events is append-only'); END;

-- Dispatch gate: prompt_runs claim (queued → running) and direct running inserts.
CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_prompt_update_v1
BEFORE UPDATE OF status ON prompt_runs
WHEN NEW.status = 'running' AND OLD.status <> 'running'
  AND ${PROMPT_FREEZE_MATCH}
BEGIN SELECT RAISE(ABORT, 'emergency dispatch frozen'); END;

CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_prompt_insert_v1
BEFORE INSERT ON prompt_runs
WHEN NEW.status = 'running'
  AND ${PROMPT_FREEZE_MATCH}
BEGIN SELECT RAISE(ABORT, 'emergency dispatch frozen'); END;

-- Dispatch gate: goals may not leave a frozen state, unfreeze, or consume a round.
CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_goal_update_v1
BEFORE UPDATE OF state, dispatch_frozen ON goals
WHEN (NEW.dispatch_frozen = 0
      OR NEW.state IN ('active','waiting','blocked','needs_action','verifying','pausing'))
  AND ${GOAL_FREEZE_MATCH}
BEGIN SELECT RAISE(ABORT, 'emergency goal dispatch frozen'); END;

CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_goal_insert_v1
BEFORE INSERT ON goals
WHEN NEW.state IN ('active','waiting','blocked','needs_action','verifying','pausing')
  AND ${GOAL_FREEZE_MATCH}
BEGIN SELECT RAISE(ABORT, 'emergency goal dispatch frozen'); END;

CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_goal_claim_v1
BEFORE UPDATE OF rounds_used ON goals
WHEN NEW.rounds_used > OLD.rounds_used
  AND ${GOAL_FREEZE_MATCH}
BEGIN SELECT RAISE(ABORT, 'emergency goal dispatch frozen'); END;

-- Dispatch gate: device task leases and compute leases may not be acquired.
CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_task_lease_v1
BEFORE INSERT ON task_leases
WHEN NEW.state = 'held'
  AND EXISTS (
    SELECT 1 FROM emergency_stops s
    JOIN emergency_freeze_scopes f ON f.stop_id = s.id
    JOIN work_items wi ON wi.id = NEW.work_item_id
    JOIN projects p ON p.id = wi.project_id
    WHERE s.status IN ('requested','confirmed') AND s.freeze_mode = 'all'
      AND (
        (f.scope_kind = 'workspace' AND f.scope_id = p.workspace_id)
        OR (f.scope_kind = 'project' AND f.scope_id = p.id)
        OR (f.scope_kind = 'task' AND f.scope_id = NEW.work_item_id)
        OR (f.scope_kind = 'agent' AND EXISTS (
          SELECT 1 FROM agent_assignments aa
          WHERE aa.agent_id = f.scope_id AND aa.status = 'assigned'
            AND aa.task_ref = NEW.work_item_id
        ))
      )
  )
BEGIN SELECT RAISE(ABORT, 'emergency execution frozen'); END;

CREATE TRIGGER IF NOT EXISTS trg_emergency_dispatch_compute_lease_v1
BEFORE INSERT ON compute_leases
WHEN NEW.status = 'active'
  AND EXISTS (
    SELECT 1 FROM emergency_stops s
    JOIN emergency_freeze_scopes f ON f.stop_id = s.id
    WHERE s.status IN ('requested','confirmed') AND s.freeze_mode = 'all'
      AND (
        (f.scope_kind = 'workspace'
          AND f.scope_id = (SELECT p.workspace_id FROM projects p WHERE p.id = NEW.project_id))
        OR (f.scope_kind = 'project' AND f.scope_id = NEW.project_id)
        OR (f.scope_kind = 'task' AND f.scope_id = NEW.task_ref)
        OR (f.scope_kind = 'agent' AND (
          NEW.worker_id = f.scope_id
          OR EXISTS (
            SELECT 1 FROM prompt_runs pr
            WHERE pr.id = NEW.task_ref
              AND COALESCE(json_extract(pr.context_json, '$.agentId'),
                           json_extract(pr.metadata_json, '$.agentId')) = f.scope_id
          )
        ))
      )
  )
BEGIN SELECT RAISE(ABORT, 'emergency execution frozen'); END;
`;

/** Create the additive `emergency_*` tables + dispatch-gate triggers. Idempotent. */
export function ensureEmergencySchema(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('ensureEmergencySchema requires a SQLite store handle');
  }
  db.exec(EMERGENCY_SCHEMA_SQL);
  return true;
}

// ---------------------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------------------

function idText(value, field, { required = true, max = 200 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (!required) return null;
    fail('emergency/invalid-input', `${field} is required`, 400, { field });
  }
  if (typeof value !== 'string') fail('emergency/invalid-input', `${field} must be a string`, 400, { field });
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) {
    fail('emergency/invalid-input', `${field} must be 1-${max} printable characters`, 400, { field });
  }
  return text;
}

function reasonText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail('emergency/invalid-input', 'reason must be a string', 400, { field: 'reason' });
  const text = value.trim();
  if (text.length > 2000) fail('emergency/invalid-input', 'reason must be at most 2000 characters', 400, { field: 'reason' });
  return text || null;
}

function normalizeScope(scope) {
  if (!isRecord(scope)) fail('emergency/invalid-input', 'scope must be { type, id }', 400, { field: 'scope' });
  const type = typeof scope.type === 'string' ? scope.type.trim().toLowerCase() : '';
  if (!EMERGENCY_SCOPE_TYPES.includes(type)) {
    fail('emergency/invalid-input', `scope.type must be one of ${EMERGENCY_SCOPE_TYPES.join(', ')}`, 400, { field: 'scope.type' });
  }
  const id = idText(scope.id, 'scope.id', { required: false });
  return { type, id };
}

// ---------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------

export class EmergencyControlService {
  /**
   * @param db SQLite store (already migrated through 0063+; existing migrations are used).
   * @param options { authz?: PrincipalAuthorizationService, now?: () => Date|string|number }
   */
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      throw new EmergencyControlError('emergency/invalid-store', 'EmergencyControlService requires a SQLite store handle', 500);
    }
    this.db = db;
    this._clock = typeof options.now === 'function' ? options.now : () => new Date();
    const authz = options.authz;
    this.authz = authz && typeof authz.authorize === 'function' && typeof authz.accessibleIds === 'function'
      ? authz
      : new PrincipalAuthorizationService(db, { now: () => new Date(this.#nowMs()) });
    ensureEmergencySchema(db);
  }

  // ----- clock + basic DB helpers ------------------------------------------------------

  #nowMs() {
    const raw = this._clock();
    const ms = raw instanceof Date ? raw.getTime()
      : typeof raw === 'number' ? raw
        : typeof raw === 'string' ? Date.parse(raw) : NaN;
    if (!Number.isFinite(ms)) throw new EmergencyControlError('emergency/invalid-clock', 'now must return a valid Date, epoch ms or ISO string', 500);
    return ms;
  }

  #nowIso() { return new Date(this.#nowMs()).toISOString(); }

  #newId(prefix) { return `${prefix}_${randomBytes(9).toString('hex')}`; }

  #transaction(work) {
    if (this.db.isTransaction === true) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  #principal(context) {
    if (!isRecord(context) || !isRecord(context.principal)) {
      fail('emergency/context-required', 'a DB-derived authorization context is required', 401);
    }
    const p = context.principal;
    if (typeof p.accountId !== 'string' || !p.accountId || typeof p.userId !== 'string' || !p.userId) {
      fail('emergency/context-required', 'the authorization context has no account/user principal', 401);
    }
    if (typeof p.tenantId !== 'string' || !p.tenantId) {
      fail('emergency/context-required', 'the authorization context has no tenant', 401);
    }
    return p;
  }

  #assertContext(context) {
    const principal = this.#principal(context);
    try { this.authz.authorize(context, { type: 'search', action: 'read' }); }
    catch (error) { throw this.#wrapAuthz(error); }
    return principal;
  }

  #wrapAuthz(error) {
    if (error instanceof EmergencyControlError) return error;
    if (error instanceof PrincipalAuthorizationError) {
      const status = Number.isInteger(error.status) ? error.status : 403;
      return new EmergencyControlError('emergency/forbidden', error.message, status, {
        authzCode: error.code, ...(isRecord(error.details) ? error.details : {}),
      });
    }
    return error;
  }

  #authorize(context, request) {
    try { return this.authz.authorize(context, request); }
    catch (error) { throw this.#wrapAuthz(error); }
  }

  #manageableWorkspaceIds(context) {
    try { return this.authz.accessibleIds(context, { type: 'workspace', action: 'manage' }); }
    catch (error) { throw this.#wrapAuthz(error); }
  }

  #workspaceIdsForAgentOrg(context, orgId) {
    const allowed = new Set(this.#manageableWorkspaceIds(context));
    const rows = this.db.prepare('SELECT id FROM workspaces WHERE org_id = ?').all(orgId);
    return rows.map((row) => row.id).filter((id) => allowed.has(id));
  }

  #assertAgentAccess(context, agent) {
    const allowed = this.#workspaceIdsForAgentOrg(context, agent.org_id);
    if (allowed.length) return allowed;
    // Classify the denial: an active member without manage → 403, everyone else → 404.
    const principal = this.#principal(context);
    const member = this.db.prepare(`SELECT 1 AS ok FROM shall_account_memberships m
        JOIN shall_accounts a ON a.id = m.account_id
        WHERE a.user_id = ? AND m.organization_id = ? AND m.status = 'active'
        UNION ALL
        SELECT 1 AS ok FROM org_members WHERE user_id = ? AND org_id = ?`).get(
      principal.userId, agent.org_id, principal.userId, agent.org_id,
    );
    if (member) fail('emergency/forbidden', 'your role does not permit managing this agent', 403, { agentId: agent.id });
    fail('emergency/not-found', 'agent not found for this principal', 404, { agentId: agent.id });
  }

  // ----- scope resolution + authorization ----------------------------------------------

  #projectIdsForWorkspaces(workspaceIds) {
    if (!workspaceIds.length) return [];
    return this.db.prepare(
      `SELECT id FROM projects WHERE workspace_id IN (${placeholders(workspaceIds.length)}) ORDER BY id`,
    ).all(...workspaceIds).map((row) => row.id);
  }

  #agentProjectIds(agentId, allowedWorkspaceIds) {
    const rows = this.db.prepare(`SELECT DISTINCT p.id AS id, p.workspace_id AS workspace_id FROM projects p WHERE p.id IN (
        SELECT pr.project_id FROM prompt_runs pr
        WHERE COALESCE(json_extract(pr.context_json, '$.agentId'),
                       json_extract(pr.metadata_json, '$.agentId')) = ?
           OR pr.id IN (SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned')
           OR (pr.work_item_id IS NOT NULL AND pr.work_item_id IN (SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned'))
        UNION
        SELECT wi.project_id FROM agent_assignments aa JOIN work_items wi ON wi.id = aa.task_ref
        WHERE aa.agent_id = ? AND aa.status = 'assigned'
      )`).all(agentId, agentId, agentId, agentId);
    const allowed = new Set(allowedWorkspaceIds);
    return rows.filter((row) => allowed.has(row.workspace_id)).map((row) => row.id);
  }

  /**
   * Resolve + authorize one scope. Returns the concrete target sets and the freeze
   * scopes written into emergency_freeze_scopes. Throws before any write.
   */
  #resolveScope(context, scopeType, scopeId, control) {
    const principal = this.#principal(context);

    if (!EMERGENCY_CONTROL_SCOPES[control]?.includes(scopeType)) {
      fail('emergency/scope-not-supported', `${control} does not support scope ${scopeType}`, 400, {
        control, scopeType, allowedScopes: EMERGENCY_CONTROL_SCOPES[control] ?? [],
      });
    }

    if (scopeType === 'account') {
      const id = scopeId ?? principal.accountId;
      if (id !== principal.accountId) {
        fail('emergency/forbidden', 'account scope must be the authenticated account', 403, { scopeId: id });
      }
      const workspaceIds = this.#manageableWorkspaceIds(context);
      if (!workspaceIds.length) {
        fail('emergency/nothing-authorized', 'the account has no workspace it may manage', 403);
      }
      const projectIds = this.#projectIdsForWorkspaces(workspaceIds);
      return {
        scopeType, scopeId: id, workspaceIds, projectIds,
        freezeScopes: workspaceIds.map((wsId) => ({ kind: 'workspace', id: wsId })),
        agentId: null, agentOrgId: null, promptIds: null, targetWorkItemIds: null,
        spendPairs: [
          ...workspaceIds.map((wsId) => ['workspace', wsId]),
          ...projectIds.map((projectId) => ['project', projectId]),
        ],
      };
    }

    if (scopeType === 'workspace') {
      if (!scopeId) fail('emergency/invalid-input', 'scope.id is required for workspace scope', 400, { field: 'scope.id' });
      this.#authorize(context, { type: 'workspace', id: scopeId, action: 'manage' });
      const projectIds = this.#projectIdsForWorkspaces([scopeId]);
      return {
        scopeType, scopeId, workspaceIds: [scopeId], projectIds,
        freezeScopes: [{ kind: 'workspace', id: scopeId }],
        agentId: null, agentOrgId: null, promptIds: null, targetWorkItemIds: null,
        spendPairs: [
          ['workspace', scopeId],
          ...projectIds.map((projectId) => ['project', projectId]),
        ],
      };
    }

    if (scopeType === 'project') {
      if (!scopeId) fail('emergency/invalid-input', 'scope.id is required for project scope', 400, { field: 'scope.id' });
      this.#authorize(context, { type: 'project', id: scopeId, action: 'manage' });
      const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(scopeId);
      if (!project) fail('emergency/not-found', 'project not found', 404, { projectId: scopeId });
      return {
        scopeType, scopeId, workspaceIds: [project.workspace_id], projectIds: [project.id],
        freezeScopes: [{ kind: 'project', id: scopeId }],
        agentId: null, agentOrgId: null, promptIds: null, targetWorkItemIds: null,
        spendPairs: [['project', project.id]],
      };
    }

    if (scopeType === 'agent') {
      if (!scopeId) fail('emergency/invalid-input', 'scope.id is required for agent scope', 400, { field: 'scope.id' });
      const agent = this.db.prepare('SELECT * FROM agent_definitions WHERE id = ?').get(scopeId);
      if (!agent) fail('emergency/not-found', 'agent not found for this principal', 404, { agentId: scopeId });
      const allowedWorkspaces = this.#assertAgentAccess(context, agent);
      const projectIds = this.#agentProjectIds(scopeId, allowedWorkspaces);
      const projectRows = projectIds.length
        ? this.db.prepare(`SELECT id, workspace_id FROM projects WHERE id IN (${placeholders(projectIds.length)})`).all(...projectIds)
        : [];
      const workspaceIds = [...new Set(projectRows.map((row) => row.workspace_id))];
      return {
        scopeType, scopeId, workspaceIds, projectIds,
        freezeScopes: [{ kind: 'agent', id: scopeId }],
        agentId: scopeId, agentOrgId: agent.org_id, promptIds: null, targetWorkItemIds: null,
        spendPairs: projectIds.map((projectId) => ['project', projectId]),
      };
    }

    // scopeType === 'task' — Stop Current Task. `scope.id` is a prompt_run id or a work_item id.
    if (!scopeId) fail('emergency/invalid-input', 'scope.id is required for task scope', 400, { field: 'scope.id' });
    const prompt = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(scopeId);
    if (prompt) {
      this.#authorize(context, { type: 'prompt', id: prompt.id, action: 'execute' });
      const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(prompt.project_id);
      if (!project) fail('emergency/not-found', 'task project not found', 404, { taskId: scopeId });
      const promptIds = [prompt.id];
      const targetWorkItemIds = prompt.work_item_id ? [prompt.work_item_id] : [];
      const freezeScopes = [{ kind: 'task', id: prompt.id }];
      if (prompt.work_item_id) freezeScopes.push({ kind: 'task', id: prompt.work_item_id });
      return {
        scopeType, scopeId, workspaceIds: [project.workspace_id], projectIds: [project.id],
        freezeScopes, agentId: null, agentOrgId: null,
        promptIds, targetWorkItemIds,
        spendPairs: [['project', project.id]],
      };
    }
    const workItem = this.db.prepare('SELECT * FROM work_items WHERE id = ?').get(scopeId);
    if (!workItem) fail('emergency/not-found', 'task not found for this principal', 404, { taskId: scopeId });
    this.#authorize(context, { type: 'work_item', id: workItem.id, action: 'execute' });
    const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(workItem.project_id);
    if (!project) fail('emergency/not-found', 'task project not found', 404, { taskId: scopeId });
    const promptIds = this.db.prepare('SELECT id FROM prompt_runs WHERE work_item_id = ?').all(workItem.id).map((row) => row.id);
    return {
      scopeType, scopeId, workspaceIds: [project.workspace_id], projectIds: [project.id],
      freezeScopes: [{ kind: 'task', id: workItem.id }, ...promptIds.map((id) => ({ kind: 'task', id }))],
      agentId: null, agentOrgId: null,
      promptIds, targetWorkItemIds: [workItem.id],
      spendPairs: [['project', project.id]],
    };
  }

  /** Authorize an already-recorded stop's scope for read / confirm / resume. */
  #assertStopScopeAccess(context, stop) {
    const principal = this.#principal(context);
    if (stop.scope_type === 'account') {
      if (stop.scope_id !== principal.accountId) {
        fail('emergency/not-found', 'stop not found for this principal', 404, { stopId: stop.id });
      }
      return;
    }
    if (stop.scope_type === 'workspace') {
      this.#authorize(context, { type: 'workspace', id: stop.scope_id, action: 'manage' });
      return;
    }
    if (stop.scope_type === 'project') {
      this.#authorize(context, { type: 'project', id: stop.scope_id, action: 'manage' });
      return;
    }
    if (stop.scope_type === 'agent') {
      const agent = this.db.prepare('SELECT * FROM agent_definitions WHERE id = ?').get(stop.scope_id);
      if (!agent) fail('emergency/not-found', 'agent not found for this principal', 404, { agentId: stop.scope_id });
      this.#assertAgentAccess(context, agent);
      return;
    }
    if (stop.scope_type === 'task') {
      const prompt = this.db.prepare('SELECT id FROM prompt_runs WHERE id = ?').get(stop.scope_id);
      if (prompt) { this.#authorize(context, { type: 'prompt', id: prompt.id, action: 'execute' }); return; }
      const workItem = this.db.prepare('SELECT id FROM work_items WHERE id = ?').get(stop.scope_id);
      if (workItem) { this.#authorize(context, { type: 'work_item', id: workItem.id, action: 'execute' }); return; }
      fail('emergency/not-found', 'stop not found for this principal', 404, { stopId: stop.id });
    }
    fail('emergency/not-found', 'stop not found for this principal', 404, { stopId: stop.id });
  }

  #canViewStop(context, stop) {
    try {
      const principal = this.#assertContext(context);
      if (stop.actor_account_id === principal.accountId) return true;
      this.#assertStopScopeAccess(context, stop);
      return true;
    } catch { return false; }
  }

  #requireStop(stopId) {
    const id = idText(stopId, 'stopId');
    const stop = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(id);
    if (!stop) fail('emergency/not-found', 'emergency stop not found', 404, { stopId: id });
    return stop;
  }

  // ----- event log + targets ----------------------------------------------------------

  #event(stop, event, detail = {}, { audit = true } = {}) {
    const at = this.#nowIso();
    const seq = (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM emergency_stop_events WHERE stop_id = ?').get(stop.id)?.maxSeq ?? 0) + 1;
    const eventId = this.#newId('esv');
    this.db.prepare(`INSERT INTO emergency_stop_events
        (id, stop_id, seq, at, event, actor_account_id, actor_user_id, detail_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      eventId, stop.id, seq, at, event, stop.actor_account_id ?? null, stop.actor_user_id ?? null,
      JSON.stringify(detail),
    );
    if (audit) {
      try {
        this.db.prepare(`INSERT INTO audit_events
            (id, ts, tenant_id, user_id, project_id, work_item_id, action, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
          this.#newId('ae_em'), at, stop.tenant_id ?? null, stop.actor_user_id ?? null,
          stop.scope_type === 'project' ? stop.scope_id : null, null,
          `emergency.${event}`,
          JSON.stringify({ stopId: stop.id, control: stop.control, scope: { type: stop.scope_type, id: stop.scope_id }, ...detail }),
        );
      } catch { /* canonical audit must not break the safety transaction */ }
    }
    return eventId;
  }

  #recordTarget(stop, kind, targetId, effect, irreversible, detail = {}) {
    this.db.prepare(`INSERT OR IGNORE INTO emergency_stop_targets
        (stop_id, kind, target_id, effect, irreversible, detail_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      stop.id, kind, targetId, effect, irreversible ? 1 : 0, JSON.stringify(detail), this.#nowIso(),
    );
  }

  // ----- the public lifecycle ---------------------------------------------------------

  /**
   * Request one emergency control. This is the single entry point behind all seven
   * helpers. Returns the stop report. With a repeated idempotencyKey the existing stop
   * is returned unchanged (`idempotent: true`).
   */
  requestStop(input = {}) {
    if (!isRecord(input)) fail('emergency/invalid-input', 'input must be an object', 400);
    const context = input.context;
    const principal = this.#principal(context);
    const control = typeof input.control === 'string' ? input.control.trim() : '';
    if (!Object.values(EMERGENCY_CONTROLS).includes(control)) {
      fail('emergency/invalid-input', `control must be one of ${Object.values(EMERGENCY_CONTROLS).join(', ')}`, 400, { field: 'control' });
    }
    const scope = normalizeScope(input.scope);
    const reason = reasonText(input.reason);
    const idempotencyKey = input.idempotencyKey === undefined || input.idempotencyKey === null
      ? null : idText(input.idempotencyKey, 'idempotencyKey', { max: 200 });

    if (idempotencyKey) {
      const existing = this.db.prepare('SELECT * FROM emergency_stops WHERE actor_account_id = ? AND idempotency_key = ?')
        .get(principal.accountId, idempotencyKey);
      if (existing) {
        if (existing.control !== control || existing.scope_type !== scope.type
            || (scope.id !== null && scope.id !== undefined && scope.id !== existing.scope_id)) {
          fail('emergency/idempotency-conflict', 'idempotencyKey was already used for a different control/scope', 409, {
            stopId: existing.id, control: existing.control, scope: { type: existing.scope_type, id: existing.scope_id },
          });
        }
        return { ...this.#describe(existing), idempotent: true };
      }
    }

    // Authorization + target resolution BEFORE any write. Fail-closed: nothing exists.
    const resolved = this.#resolveScope(context, scope.type, scope.id, control);

    return this.#transaction(() => {
      const now = this.#nowIso();
      const stopId = this.#newId('emg');
      const freezeMode = control === EMERGENCY_CONTROLS.STOP_PAID_OPERATIONS ? 'paid_only' : 'all';
      const resumable = control === EMERGENCY_CONTROLS.REVOKE_REMOTE_ACCESS ? 0 : 1;
      this.db.prepare(`INSERT INTO emergency_stops
          (id, control, scope_type, scope_id, tenant_id, actor_account_id, actor_user_id, reason,
           status, freeze_mode, resumable, idempotency_key, requested_at, summary_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?, '{}')`).run(
        stopId, control, resolved.scopeType, resolved.scopeId, principal.tenantId,
        principal.accountId, principal.userId, reason, freezeMode, resumable, idempotencyKey, now,
      );
      let stop = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stopId);
      this.#event(stop, 'requested', { reason, freezeMode, resumable: Boolean(resumable), scopeId: resolved.scopeId });

      // 1) FREEZE FIRST — in the same transaction as all cancellations below.
      // Remote-access revocation does not pause local execution, so it writes no
      // dispatch freeze at all (a revoked session is not a stopped scheduler).
      const freezeScopes = control === EMERGENCY_CONTROLS.REVOKE_REMOTE_ACCESS ? [] : resolved.freezeScopes;
      for (const freeze of freezeScopes) {
        this.db.prepare('INSERT OR IGNORE INTO emergency_freeze_scopes (stop_id, scope_kind, scope_id) VALUES (?, ?, ?)')
          .run(stop.id, freeze.kind, freeze.id);
      }
      if (freezeScopes.length) {
        this.#event(stop, 'dispatch_frozen', {
          freezeScopes,
          freezeMode,
          atomic: true,
        });
      }

      // 2) Then the control-specific effects.
      const summary = control === EMERGENCY_CONTROLS.REVOKE_REMOTE_ACCESS
        ? this.#applyRemoteRevocation(stop, resolved)
        : this.#applyExecutionEffects(stop, resolved, { control, freezeMode });

      // 3) Checkpoint snapshot is recorded, never modified.
      const checkpointCounts = this.#snapshotCheckpoints(stop, summary);

      // 4) Requested vs confirmed.
      const pending = this.#pendingTargets(stop.id);
      const summaryDoc = {
        counts: summary.counts,
        checkpointsPreserved: checkpointCounts,
        pendingAtRequest: pending,
        frozenAt: now,
        control,
      };
      if (pending.length === 0) {
        this.db.prepare(`UPDATE emergency_stops SET status = 'confirmed', confirmed_at = ?, summary_json = ? WHERE id = ?`)
          .run(now, JSON.stringify(summaryDoc), stop.id);
        stop = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stop.id);
        this.#event(stop, 'confirmed', { immediate: true, pending: [] });
      } else {
        this.db.prepare('UPDATE emergency_stops SET summary_json = ? WHERE id = ?').run(JSON.stringify(summaryDoc), stop.id);
        stop = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stop.id);
        this.#event(stop, 'awaiting_confirmation', { pending });
      }
      return this.#describe(stop);
    });
  }

  // Convenience wrappers for each named control ----------------------------------------

  stopCurrentTask({ context, promptRunId, workItemId, taskId, reason, idempotencyKey } = {}) {
    const id = taskId ?? promptRunId ?? workItemId;
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.STOP_CURRENT_TASK, scope: { type: 'task', id }, reason, idempotencyKey });
  }

  stopAgent({ context, agentId, reason, idempotencyKey } = {}) {
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.STOP_AGENT, scope: { type: 'agent', id: agentId }, reason, idempotencyKey });
  }

  pauseWorkspace({ context, workspaceId, reason, idempotencyKey } = {}) {
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.PAUSE_WORKSPACE, scope: { type: 'workspace', id: workspaceId }, reason, idempotencyKey });
  }

  pauseAllAuthorizedJobs({ context, reason, idempotencyKey } = {}) {
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.PAUSE_ALL_AUTHORIZED_JOBS, scope: { type: 'account' }, reason, idempotencyKey });
  }

  stopPaidOperations({ context, scope = { type: 'account' }, reason, idempotencyKey } = {}) {
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.STOP_PAID_OPERATIONS, scope, reason, idempotencyKey });
  }

  revokeRemoteAccess({ context, scope = { type: 'account' }, reason, idempotencyKey } = {}) {
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.REVOKE_REMOTE_ACCESS, scope, reason, idempotencyKey });
  }

  stopAllManagedExecution({ context, scope = { type: 'account' }, reason, idempotencyKey } = {}) {
    return this.requestStop({ context, control: EMERGENCY_CONTROLS.STOP_ALL_MANAGED_EXECUTION, scope, reason, idempotencyKey });
  }

  // ----- effect application ------------------------------------------------------------

  /**
   * Apply prompt/goal/lease/spend effects. Every selection is constrained by the
   * authorized resolved scope; nothing outside it is read for update.
   */
  #applyExecutionEffects(stop, resolved, { control, freezeMode }) {
    const now = this.#nowIso();
    const pauseType = PAUSE_CONTROLS.has(control);
    const paidOnly = freezeMode === 'paid_only';
    // Candidate queries read this flag for paid-only lease filtering.
    resolved.paidOnly = paidOnly;
    const isAgent = control === EMERGENCY_CONTROLS.STOP_AGENT;
    const counts = {};
    const bump = (kind, effect) => { counts[`${kind}.${effect}`] = (counts[`${kind}.${effect}`] ?? 0) + 1; };

    // ---- prompt_runs ---------------------------------------------------------------
    const promptCandidates = this.#promptCandidates(resolved);
    const runningTargets = [];
    const affectedWorkItemIds = new Set();
    const paidPromptIds = [];
    for (const run of promptCandidates) {
      const paid = isPaidPromptRun(run);
      if (paid) paidPromptIds.push(run.id);
      if (paidOnly && !paid) continue;
      if (run.work_item_id) affectedWorkItemIds.add(run.work_item_id);
      if (run.status === 'running') {
        if (!run.cancel_requested) {
          this.db.prepare(`UPDATE prompt_runs SET cancel_requested = 1, cancel_reason = ?, updated_at = ?
              WHERE id = ? AND status = 'running'`).run(`emergency:${control}: ${stop.reason ?? 'operator requested'}`, now, run.id);
          bump('prompt_run', 'cancel_requested');
        }
        this.#recordTarget(stop, 'prompt_run', run.id, 'cancel_requested', true, {
          previousStatus: 'running', leaseOwner: run.lease_owner ?? null,
          reversal: 'explicit_requeue_required', workItemId: run.work_item_id ?? null,
        });
        runningTargets.push(run.id);
      } else if (pauseType) {
        this.#recordTarget(stop, 'prompt_run', run.id, 'queued_preserved', false, {
          status: run.status, workItemId: run.work_item_id ?? null,
        });
        bump('prompt_run', 'queued_preserved');
      } else {
        const changed = this.db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1,
            cancel_reason = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
            WHERE id = ? AND status IN ('queued','waiting')`).run(
          `emergency:${control}: ${stop.reason ?? 'operator requested'}`, now, now, run.id,
        );
        if (Number(changed.changes ?? 0) > 0) bump('prompt_run', 'cancelled_queued');
        this.#recordTarget(stop, 'prompt_run', run.id, 'cancelled_queued', true, {
          previousStatus: run.status, reversal: 'explicit_requeue_required', workItemId: run.work_item_id ?? null,
        });
      }
    }

    // ---- goals ---------------------------------------------------------------------
    const goalCandidates = this.#goalCandidates(resolved, { paidOnly });
    for (const goal of goalCandidates) {
      const changed = this.db.prepare(`UPDATE goals SET state = 'paused', dispatch_frozen = 1,
          paused_at = COALESCE(paused_at, ?), state_reason = ?, updated_at = ?
          WHERE id = ? AND state IN ('active','pausing','waiting','blocked','needs_action','verifying')`).run(
        now, `emergency:${control}: ${stop.reason ?? 'operator requested'}`, now, goal.id,
      );
      if (Number(changed.changes ?? 0) === 0) continue;
      try {
        this.db.prepare(`INSERT INTO goal_events (id, goal_id, type, actor_user_id, revision_number, detail_json, created_at)
            VALUES (?, ?, 'emergency_paused', ?, ?, ?, ?)`).run(
          this.#newId('gevt'), goal.id, stop.actor_user_id, goal.current_revision,
          JSON.stringify({ goalId: goal.id, workspaceId: goal.workspace_id, emergencyStopId: stop.id, control, reason: stop.reason, previousState: goal.state, dispatchFrozen: true }),
          now,
        );
      } catch { /* goal history is best-effort; the state change is authoritative */ }
      this.#recordTarget(stop, 'goal', goal.id, 'paused', false, {
        previousState: goal.state, dispatchFrozen: true,
        reversal: 'goal_resume_required',
      });
      bump('goal', 'paused');
    }

    // ---- task_leases (device fencing) ----------------------------------------------
    const taskLeaseCandidates = this.#taskLeaseCandidates(resolved, {
      affectedWorkItemIds: [...affectedWorkItemIds], paidPromptIds, isAgent,
    });
    for (const lease of taskLeaseCandidates) {
      const changed = this.db.prepare("UPDATE task_leases SET state = 'fenced' WHERE id = ? AND state = 'held'").run(lease.id);
      if (Number(changed.changes ?? 0) === 0) continue;
      this.#recordTarget(stop, 'task_lease', lease.id, 'fenced', true, {
        workItemId: lease.work_item_id, deviceId: lease.device_id, fencingToken: lease.fencing_token,
        previousState: 'held', reversal: 'new_lease_required',
      });
      affectedWorkItemIds.add(lease.work_item_id);
      bump('task_lease', 'fenced');
    }

    // ---- compute_leases -------------------------------------------------------------
    const computeLeaseCandidates = this.#computeLeaseCandidates(resolved, {
      affectedWorkItemIds: [...affectedWorkItemIds], paidPromptIds, isAgent,
      promptIds: resolved.promptIds, targetWorkItemIds: resolved.targetWorkItemIds,
    });
    for (const lease of computeLeaseCandidates) {
      const changed = this.db.prepare(`UPDATE compute_leases SET status = 'released', updated_at = ?
          WHERE id = ? AND status = 'active'`).run(now, lease.id);
      if (Number(changed.changes ?? 0) === 0) continue;
      this.#recordTarget(stop, 'compute_lease', lease.id, 'released', true, {
        projectId: lease.project_id, nodeId: lease.node_id, workerId: lease.worker_id, taskRef: lease.task_ref,
        previousState: 'active', reversal: 'new_lease_required',
      });
      bump('compute_lease', 'released');
    }

    // ---- stop_agent: pause the agent itself + release assignments --------------------
    if (isAgent) {
      const agent = this.db.prepare('SELECT * FROM agent_definitions WHERE id = ?').get(resolved.scopeId);
      if (agent && agent.lifecycle_status === 'active') {
        this.db.prepare("UPDATE agent_definitions SET lifecycle_status = 'paused' WHERE id = ? AND lifecycle_status = 'active'")
          .run(agent.id);
        this.#recordTarget(stop, 'agent', agent.id, 'lifecycle_paused', false, { previousStatus: 'active' });
        bump('agent', 'lifecycle_paused');
      }
      const assignments = this.db.prepare("SELECT * FROM agent_assignments WHERE agent_id = ? AND status = 'assigned'").all(resolved.scopeId);
      for (const assignment of assignments) {
        this.db.prepare("UPDATE agent_assignments SET status = 'released' WHERE id = ? AND status = 'assigned'").run(assignment.id);
        this.#recordTarget(stop, 'agent_assignment', assignment.id, 'released', true, {
          agentId: assignment.agent_id, taskRef: assignment.task_ref ?? null,
          reversal: 'manual_reassignment_required',
        });
        bump('agent_assignment', 'released');
      }
    }

    // ---- paid operations: revoke spending authorizations + disable paid categories --
    if (control === EMERGENCY_CONTROLS.STOP_PAID_OPERATIONS || control === EMERGENCY_CONTROLS.STOP_ALL_MANAGED_EXECUTION) {
      if (resolved.spendPairs.length) {
        const pairClause = resolved.spendPairs.map(() => '(scope = ? AND scope_id = ?)').join(' OR ');
        const pairParams = resolved.spendPairs.flatMap(([scopeName, scopeRef]) => [scopeName, scopeRef]);
        const auths = this.db.prepare(`SELECT * FROM spending_authorizations
            WHERE revoked_at IS NULL AND (${pairClause}) ORDER BY id`).all(...pairParams);
        for (const auth of auths) {
          const changed = this.db.prepare('UPDATE spending_authorizations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, auth.id);
          if (Number(changed.changes ?? 0) === 0) continue;
          this.#recordTarget(stop, 'spending_authorization', auth.id, 'revoked', true, {
            scope: auth.scope, scopeId: auth.scope_id, category: auth.category,
            provider: auth.provider ?? null, service: auth.service ?? null,
            maxAmountCents: auth.max_amount_cents, previousExpiresAt: auth.expires_at,
            reversal: 'new_authorization_required',
          });
          bump('spending_authorization', 'revoked');
        }
        const policies = this.db.prepare(`SELECT * FROM spending_policies WHERE ${pairClause}`).all(...pairParams);
        for (const policy of policies) {
          const raw = parseJson(policy.categories_enabled_json, []);
          if (!Array.isArray(raw)) continue;
          const removed = raw.filter((item) => PAID_CATEGORIES.has(String(item).toUpperCase()));
          if (!removed.length) continue;
          const kept = raw.filter((item) => !PAID_CATEGORIES.has(String(item).toUpperCase()));
          this.db.prepare('UPDATE spending_policies SET categories_enabled_json = ? WHERE scope = ? AND scope_id = ?')
            .run(JSON.stringify(kept), policy.scope, policy.scope_id);
          this.#recordTarget(stop, 'spending_policy', `${policy.scope}:${policy.scope_id}`, 'paid_categories_disabled', true, {
            scope: policy.scope, scopeId: policy.scope_id, removed,
            reversal: 'explicit_policy_change_required',
          });
          bump('spending_policy', 'paid_categories_disabled');
        }
      }
    }

    return { counts, runningTargets, paidPromptIds };
  }

  // ----- candidate queries -------------------------------------------------------------

  #promptCandidates(resolved) {
    const projectIds = resolved.projectIds ?? [];
    const clauses = [];
    const params = [];
    if (projectIds.length) {
      clauses.push(`project_id IN (${placeholders(projectIds.length)})`);
      params.push(...projectIds);
    } else if (resolved.scopeType === 'agent') {
      // No linked projects → no prompt runs for this agent.
      return [];
    } else {
      return [];
    }
    if (resolved.agentId) {
      clauses.push(`(COALESCE(json_extract(context_json, '$.agentId'), json_extract(metadata_json, '$.agentId')) = ?
          OR id IN (SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned')
          OR (work_item_id IS NOT NULL AND work_item_id IN (SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned')))`);
      params.push(resolved.agentId, resolved.agentId, resolved.agentId);
    }
    if (resolved.scopeType === 'task') {
      const promptIds = resolved.promptIds ?? [];
      const workItemIds = resolved.targetWorkItemIds ?? [];
      const ors = [];
      if (promptIds.length) { ors.push(`id IN (${placeholders(promptIds.length)})`); params.push(...promptIds); }
      if (workItemIds.length) { ors.push(`(work_item_id IS NOT NULL AND work_item_id IN (${placeholders(workItemIds.length)}))`); params.push(...workItemIds); }
      if (!ors.length) return [];
      clauses.push(`(${ors.join(' OR ')})`);
    }
    clauses.push("status IN ('queued','running','waiting')");
    const sql = `SELECT * FROM prompt_runs WHERE ${clauses.join(' AND ')} ORDER BY created_at, id`;
    return this.db.prepare(sql).all(...params);
  }

  #goalCandidates(resolved, { paidOnly }) {
    const workspaceIds = resolved.workspaceIds ?? [];
    const clauses = ["state IN ('active','pausing','waiting','blocked','needs_action','verifying')"];
    const params = [];
    if (workspaceIds.length) {
      clauses.push(`workspace_id IN (${placeholders(workspaceIds.length)})`);
      params.push(...workspaceIds);
    } else {
      return [];
    }
    if (resolved.scopeType === 'project') {
      clauses.push('project_id = ?'); params.push(resolved.scopeId);
    }
    if (resolved.scopeType === 'agent') {
      clauses.push(`id IN (SELECT ga.goal_id FROM goal_attachments ga JOIN prompt_runs pr ON pr.id = ga.prompt_run_id
          WHERE ga.detached_at IS NULL AND (
            COALESCE(json_extract(pr.context_json, '$.agentId'), json_extract(pr.metadata_json, '$.agentId')) = ?
            OR pr.id IN (SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned')
            OR (pr.work_item_id IS NOT NULL AND pr.work_item_id IN (SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned'))
          ))`);
      params.push(resolved.scopeId, resolved.scopeId, resolved.scopeId);
    }
    if (resolved.scopeType === 'task') {
      const promptIds = resolved.promptIds ?? [];
      const workItemIds = resolved.targetWorkItemIds ?? [];
      const ors = [];
      if (promptIds.length) { ors.push(`id IN (${placeholders(promptIds.length)})`); params.push(...promptIds); }
      if (workItemIds.length) { ors.push(`(work_item_id IS NOT NULL AND work_item_id IN (${placeholders(workItemIds.length)}))`); params.push(...workItemIds); }
      if (!ors.length) return [];
      clauses.push(`id IN (SELECT goal_id FROM goal_attachments WHERE detached_at IS NULL AND prompt_run_id IN (SELECT id FROM prompt_runs WHERE ${ors.join(' OR ')}))`);
    }
    if (paidOnly) clauses.push('budget_limit_usd > 0');
    return this.db.prepare(`SELECT * FROM goals WHERE ${clauses.join(' AND ')} ORDER BY id`).all(...params);
  }

  #taskLeaseCandidates(resolved, { affectedWorkItemIds, paidPromptIds, isAgent }) {
    const projectIds = resolved.projectIds ?? [];
    if (!projectIds.length) return [];
    const clauses = ["l.state = 'held'"];
    const params = [...projectIds];
    clauses.push(`wi.project_id IN (${placeholders(projectIds.length)})`);
    if (isAgent) {
      const workItems = (resolved.targetWorkItemIds ?? []);
      const agentPromptIds = this.db.prepare(`SELECT id FROM prompt_runs WHERE COALESCE(json_extract(context_json,'$.agentId'), json_extract(metadata_json,'$.agentId')) = ?`)
        .all(resolved.agentId).map((row) => row.id);
      const scopeWorkItems = [...new Set([
        ...this.db.prepare("SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned'").all(resolved.agentId)
          .map((row) => row.task_ref).filter(Boolean),
        ...workItems,
      ])];
      const ors = [];
      if (scopeWorkItems.length) { ors.push(`l.work_item_id IN (${placeholders(scopeWorkItems.length)})`); params.push(...scopeWorkItems); }
      if (agentPromptIds.length) {
        ors.push(`l.work_item_id IN (SELECT work_item_id FROM prompt_runs WHERE work_item_id IS NOT NULL AND id IN (${placeholders(agentPromptIds.length)}))`);
        params.push(...agentPromptIds);
      }
      if (!ors.length) return [];
      clauses.push(`(${ors.join(' OR ')})`);
    }
    if (resolved.scopeType === 'task') {
      const promptWorkItems = (resolved.promptIds ?? []).length
        ? this.db.prepare(`SELECT work_item_id FROM prompt_runs WHERE work_item_id IS NOT NULL AND id IN (${placeholders(resolved.promptIds.length)})`)
          .all(...resolved.promptIds).map((row) => row.work_item_id)
        : [];
      const workItems = [...new Set([...(resolved.targetWorkItemIds ?? []), ...promptWorkItems])];
      if (!workItems.length) return [];
      clauses.push(`l.work_item_id IN (${placeholders(workItems.length)})`);
      params.push(...workItems);
    }
    const sql = `SELECT l.* FROM task_leases l
      JOIN work_items wi ON wi.id = l.work_item_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY l.id`;
    let rows = this.db.prepare(sql).all(...params);
    // paid_only: restrict to work items touched by paid prompt runs
    if (resolved.paidOnly === true) {
      const paidItems = new Set(affectedWorkItemIds);
      rows = rows.filter((row) => paidItems.has(row.work_item_id));
    }
    return rows;
  }

  #computeLeaseCandidates(resolved, { affectedWorkItemIds, paidPromptIds, isAgent, promptIds, targetWorkItemIds }) {
    const projectIds = resolved.projectIds ?? [];
    if (!projectIds.length) return [];
    const clauses = ["status = 'active'"];
    const params = [...projectIds];
    clauses.push(`project_id IN (${placeholders(projectIds.length)})`);
    if (isAgent) {
      const agentPromptIds = this.db.prepare(`SELECT id FROM prompt_runs WHERE COALESCE(json_extract(context_json,'$.agentId'), json_extract(metadata_json,'$.agentId')) = ?`)
        .all(resolved.agentId).map((row) => row.id);
      const assignmentTaskRefs = this.db.prepare("SELECT task_ref FROM agent_assignments WHERE agent_id = ? AND status = 'assigned'").all(resolved.agentId)
        .map((row) => row.task_ref).filter(Boolean);
      const refs = [...new Set([...agentPromptIds, ...assignmentTaskRefs])];
      const ors = ['worker_id = ?'];
      const local = [resolved.agentId];
      if (refs.length) { ors.push(`task_ref IN (${placeholders(refs.length)})`); local.push(...refs); }
      clauses.push(`(${ors.join(' OR ')})`);
      params.push(...local);
    }
    if (resolved.scopeType === 'task') {
      const refs = [...new Set([...(promptIds ?? []), ...(targetWorkItemIds ?? []), ...affectedWorkItemIds])];
      if (!refs.length) return [];
      clauses.push(`task_ref IN (${placeholders(refs.length)})`);
      params.push(...refs);
    }
    let rows = this.db.prepare(`SELECT * FROM compute_leases WHERE ${clauses.join(' AND ')} ORDER BY id`).all(...params);
    if (resolved.paidOnly === true) {
      const paidRefs = new Set([...paidPromptIds, ...affectedWorkItemIds]);
      rows = rows.filter((row) => paidRefs.has(row.task_ref));
    }
    return rows;
  }

  // ----- remote access revocation ------------------------------------------------------

  #applyRemoteRevocation(stop, resolved) {
    const now = this.#nowIso();
    const principal = { userId: stop.actor_user_id };
    const counts = {};
    const bump = (kind) => { counts[kind] = (counts[kind] ?? 0) + 1; };
    let deviceIds = [];
    let pairingUserIds = [];

    if (resolved.scopeType === 'account') {
      deviceIds = this.db.prepare('SELECT id FROM devices WHERE user_id = ?').all(principal.userId).map((row) => row.id);
      pairingUserIds = [principal.userId];
    } else {
      const projectIds = resolved.projectIds ?? [];
      if (projectIds.length) {
        deviceIds = this.db.prepare(`SELECT DISTINCT device_id FROM project_devices WHERE project_id IN (${placeholders(projectIds.length)})`)
          .all(...projectIds).map((row) => row.device_id);
      }
      if (deviceIds.length) {
        pairingUserIds = this.db.prepare(`SELECT DISTINCT user_id FROM devices WHERE id IN (${placeholders(deviceIds.length)})`)
          .all(...deviceIds).map((row) => row.user_id);
      }
    }

    if (deviceIds.length) {
      const sessions = this.db.prepare(`SELECT id, device_id FROM remote_sessions
          WHERE revoked_at IS NULL AND device_id IN (${placeholders(deviceIds.length)}) ORDER BY id`).all(...deviceIds);
      for (const session of sessions) {
        const changed = this.db.prepare('UPDATE remote_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, session.id);
        if (Number(changed.changes ?? 0) === 0) continue;
        this.#recordTarget(stop, 'remote_session', session.id, 'revoked', true, {
          deviceId: session.device_id, reversal: 'new_pairing_required',
        });
        bump('remote_session');
      }
    }

    if (pairingUserIds.length) {
      const tokens = this.db.prepare(`SELECT id, user_id, label FROM pairing_tokens
          WHERE used_at IS NULL AND expires_at > ? AND user_id IN (${placeholders(pairingUserIds.length)}) ORDER BY id`)
        .all(now, ...pairingUserIds);
      for (const token of tokens) {
        const changed = this.db.prepare('UPDATE pairing_tokens SET expires_at = ? WHERE id = ? AND used_at IS NULL').run(now, token.id);
        if (Number(changed.changes ?? 0) === 0) continue;
        this.#recordTarget(stop, 'pairing_token', token.id, 'invalidated', true, {
          userId: token.user_id, label: token.label ?? null, reversal: 'new_code_required',
        });
        bump('pairing_token');
      }
    }
    return { counts, runningTargets: [] };
  }

  // ----- checkpoints -------------------------------------------------------------------

  #snapshotCheckpoints(stop, summary) {
    const workItemIds = new Set();
    const goalIds = new Set();
    for (const row of this.db.prepare('SELECT kind, target_id, detail_json FROM emergency_stop_targets WHERE stop_id = ?').all(stop.id)) {
      const detail = parseJson(row.detail_json, {});
      if (row.kind === 'prompt_run' && detail.workItemId) workItemIds.add(detail.workItemId);
      if (row.kind === 'task_lease' && detail.workItemId) workItemIds.add(detail.workItemId);
      if (row.kind === 'goal') goalIds.add(row.target_id);
    }
    // Include the linked work items of task-scope prompts even when no prompt target row exists.
    for (const row of this.db.prepare('SELECT detail_json FROM emergency_stop_targets WHERE stop_id = ?').all(stop.id)) {
      const detail = parseJson(row.detail_json, {});
      if (detail && typeof detail.workItemId === 'string') workItemIds.add(detail.workItemId);
    }
    let checkpointCount = 0;
    if (workItemIds.size) {
      const items = [...workItemIds];
      const rows = this.db.prepare(`SELECT id, work_item_id, status, git_rev, snapshot_ref, created_at FROM checkpoints
          WHERE work_item_id IN (${placeholders(items.length)}) ORDER BY id`).all(...items);
      for (const checkpoint of rows) {
        this.#recordTarget(stop, 'checkpoint', checkpoint.id, 'preserved', false, {
          workItemId: checkpoint.work_item_id, status: checkpoint.status, gitRev: checkpoint.git_rev ?? null,
          snapshotRef: checkpoint.snapshot_ref ?? null, createdAt: checkpoint.created_at ?? null,
        });
        checkpointCount += 1;
      }
    }
    for (const goalId of goalIds) {
      const rows = this.db.prepare('SELECT id, checkpoint_id, revision_number FROM goal_checkpoint_events WHERE goal_id = ? ORDER BY id').all(goalId);
      for (const ev of rows) {
        this.#recordTarget(stop, 'goal_checkpoint', ev.id, 'preserved', false, {
          goalId, checkpointId: ev.checkpoint_id, revisionNumber: ev.revision_number,
        });
        checkpointCount += 1;
      }
    }
    return checkpointCount;
  }

  // ----- in-flight / confirmation ------------------------------------------------------

  #pendingTargets(stopId) {
    return this.db.prepare(`SELECT t.target_id AS id, pr.status AS status
        FROM emergency_stop_targets t
        JOIN prompt_runs pr ON pr.id = t.target_id
        WHERE t.stop_id = ? AND t.kind = 'prompt_run' AND t.effect = 'cancel_requested'
          AND pr.status = 'running'
          AND NOT EXISTS (
            SELECT 1 FROM emergency_stop_events e
            WHERE e.stop_id = t.stop_id AND e.event = 'in_flight_acknowledged'
              AND json_extract(e.detail_json, '$.promptRunId') = t.target_id
          )
        ORDER BY t.target_id`).all(stopId).map((row) => ({ kind: 'prompt_run', id: row.id, status: row.status }));
  }

  /** Recompute in-flight state; confirms the stop when nothing is left running. */
  reconcileStop({ context, stopId } = {}) {
    const stop = this.#requireStop(stopId);
    this.#assertStopScopeAccess(context, stop);
    if (stop.status !== 'requested') return this.#describe(stop);
    return this.#transaction(() => {
      const pending = this.#pendingTargets(stop.id);
      if (pending.length) return this.#describe(stop, { pending });
      const now = this.#nowIso();
      this.db.prepare("UPDATE emergency_stops SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, ?) WHERE id = ? AND status = 'requested'")
        .run(now, stop.id);
      const updated = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stop.id);
      this.#event(updated, 'confirmed', { immediate: false, pending: [] });
      return this.#describe(updated);
    });
  }

  /** Like reconcileStop but throws 409 while in-flight work is still unacknowledged. */
  confirmStop({ context, stopId } = {}) {
    const report = this.reconcileStop({ context, stopId });
    if (report.status === 'requested') {
      fail('emergency/stop-not-confirmed', 'in-flight work has not been reconciled yet', 409, {
        stopId: report.stopId, pending: report.pending,
      });
    }
    return report;
  }

  /**
   * Runtime/worker acknowledgement that an in-flight prompt run observed the stop.
   * Records an immutable event; once no unacknowledged running target remains the stop
   * is confirmed in the same transaction.
   */
  acknowledgeStop({ context, stopId, promptRunId, note } = {}) {
    const stop = this.#requireStop(stopId);
    this.#assertStopScopeAccess(context, stop);
    if (stop.status !== 'requested') return this.#describe(stop);
    const runId = idText(promptRunId, 'promptRunId');
    const target = this.db.prepare(`SELECT 1 AS ok FROM emergency_stop_targets
        WHERE stop_id = ? AND kind = 'prompt_run' AND target_id = ? AND effect = 'cancel_requested'`).get(stop.id, runId);
    if (!target) fail('emergency/invalid-input', 'promptRunId is not an in-flight target of this stop', 400, { promptRunId: runId });
    const noteText = note == null ? null : String(note).slice(0, 500);
    return this.#transaction(() => {
      this.#event(stop, 'in_flight_acknowledged', { promptRunId: runId, note: noteText });
      const pending = this.#pendingTargets(stop.id);
      if (!pending.length) {
        const now = this.#nowIso();
        this.db.prepare("UPDATE emergency_stops SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, ?) WHERE id = ? AND status = 'requested'")
          .run(now, stop.id);
        const updated = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stop.id);
        this.#event(updated, 'confirmed', { immediate: false, pending: [] });
        return this.#describe(updated);
      }
      return this.#describe(stop, { pending });
    });
  }

  // ----- explicit authorized resume ----------------------------------------------------

  /**
   * Explicit, authorized resume. Lifts the dispatch freeze and restores the reversible
   * agent lifecycle pause. It NEVER restarts cancelled prompt runs, un-fences leases,
   * re-issues revoked credentials or spending authorizations, or resumes paused goals
   * (GoalsService.resume remains the explicit goal-level action).
   */
  resumeStop({ context, stopId, reason, force = false } = {}) {
    const stop = this.#requireStop(stopId);
    this.#assertStopScopeAccess(context, stop);
    const principal = this.#principal(context);
    if (stop.status === 'resumed') return this.#describe(stop, { idempotentResume: true });
    if (!stop.resumable) {
      fail('emergency/not-resumable', `${stop.control} cannot be resumed; revoked access must be re-paired`, 409, { stopId: stop.id, control: stop.control });
    }
    if (stop.status === 'requested' && force !== true) {
      fail('emergency/stop-not-confirmed', 'confirm the stop after in-flight work is reconciled before resuming (or pass force:true)', 409, {
        stopId: stop.id, pending: this.#pendingTargets(stop.id),
      });
    }
    const resumeReason = reasonText(reason);
    return this.#transaction(() => {
      const now = this.#nowIso();
      const beforePending = this.#pendingTargets(stop.id);
      this.db.prepare(`UPDATE emergency_stops SET status = 'resumed', resumed_at = ?, resumed_by_account_id = ?,
          resumed_by_user_id = ?, resume_reason = ? WHERE id = ? AND status <> 'resumed'`).run(
        now, principal.accountId, principal.userId, resumeReason, stop.id,
      );
      // Restore only the reversible agent lifecycle pause.
      const agentTargets = this.db.prepare("SELECT target_id, detail_json FROM emergency_stop_targets WHERE stop_id = ? AND kind = 'agent' AND effect = 'lifecycle_paused'").all(stop.id);
      for (const target of agentTargets) {
        const detail = parseJson(target.detail_json, {});
        const previous = typeof detail.previousStatus === 'string' ? detail.previousStatus : 'active';
        this.db.prepare("UPDATE agent_definitions SET lifecycle_status = ? WHERE id = ? AND lifecycle_status = 'paused'")
          .run(previous, target.target_id);
      }
      const updated = this.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stop.id);
      this.#event(updated, 'resumed', {
        reason: resumeReason,
        pendingAtResume: beforePending,
        forced: force === true && beforePending.length > 0,
        restoredAgentLifecycle: agentTargets.length,
      });
      return this.#describe(updated, { pendingAtResume: beforePending });
    });
  }

  // ----- reports / reads ---------------------------------------------------------------

  #describe(stop, extra = {}) {
    const targetRows = this.db.prepare('SELECT * FROM emergency_stop_targets WHERE stop_id = ? ORDER BY kind, target_id, effect').all(stop.id);
    const effects = targetRows.map((row) => {
      const detail = parseJson(row.detail_json, {});
      return {
        kind: row.kind,
        id: row.target_id,
        effect: row.effect,
        irreversible: Number(row.irreversible) === 1,
        reversal: typeof detail.reversal === 'string' ? detail.reversal : null,
        detail,
      };
    });
    const effectCounts = {};
    for (const row of targetRows) effectCounts[row.kind] = (effectCounts[row.kind] ?? 0) + 1;
    const irreversibleEffects = effects.filter((item) => item.irreversible);
    const checkpoints = effects.filter((item) => item.kind === 'checkpoint' || item.kind === 'goal_checkpoint');
    const pending = stop.status === 'requested' ? this.#pendingTargets(stop.id) : [];
    const freezeScopes = this.db.prepare('SELECT scope_kind, scope_id FROM emergency_freeze_scopes WHERE stop_id = ? ORDER BY scope_kind, scope_id')
      .all(stop.id).map((row) => ({ kind: row.scope_kind, id: row.scope_id }));
    const summary = parseJson(stop.summary_json, {});
    const goalsPaused = effects.filter((item) => item.kind === 'goal' && item.effect === 'paused').map((item) => item.id);
    return {
      stopId: stop.id,
      control: stop.control,
      label: EMERGENCY_CONTROL_LABELS[stop.control] ?? stop.control,
      scope: { type: stop.scope_type, id: stop.scope_id },
      status: stop.status,
      active: stop.status !== 'resumed',
      resumable: Number(stop.resumable) === 1,
      freezeMode: stop.freeze_mode,
      reason: stop.reason ?? null,
      requestedAt: stop.requested_at,
      confirmedAt: stop.confirmed_at ?? null,
      resumedAt: stop.resumed_at ?? null,
      requestedBy: { accountId: stop.actor_account_id, userId: stop.actor_user_id },
      resumedBy: stop.resumed_by_account_id ? { accountId: stop.resumed_by_account_id, userId: stop.resumed_by_user_id } : null,
      resumeReason: stop.resume_reason ?? null,
      freezeScopes,
      effectCounts,
      effects,
      irreversibleEffects,
      checkpoints: {
        preserved: checkpoints.length,
        ids: checkpoints.map((item) => item.id),
        workItemIds: checkpoints.filter((item) => item.kind === 'checkpoint').map((item) => item.id),
        goalEventIds: checkpoints.filter((item) => item.kind === 'goal_checkpoint').map((item) => item.id),
      },
      pending,
      goalsRequiringResume: stop.status === 'resumed' && goalsPaused.length ? goalsPaused : [],
      summary,
      ...extra,
    };
  }

  /** Authorized read of one stop report (404 for stops outside the principal's scope). */
  getStop({ context, stopId } = {}) {
    const stop = this.#requireStop(stopId);
    if (!this.#canViewStop(context, stop)) fail('emergency/not-found', 'emergency stop not found', 404, { stopId: stop.id });
    return this.#describe(stop);
  }

  /** Stops visible to the principal, newest first. Active stops are returned by default. */
  listStops({ context, includeResumed = false, limit = 100 } = {}) {
    this.#assertContext(context);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) fail('emergency/invalid-input', 'limit must be an integer 1-500', 400, { field: 'limit' });
    const rows = this.db.prepare('SELECT * FROM emergency_stops ORDER BY requested_at DESC, rowid DESC LIMIT 1000').all();
    const out = [];
    for (const stop of rows) {
      if (!includeResumed && stop.status === 'resumed') continue;
      if (!this.#canViewStop(context, stop)) continue;
      out.push(this.#describe(stop));
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Convenience: active (requested or confirmed) stops visible to the principal. */
  activeStops({ context, limit = 100 } = {}) {
    return this.listStops({ context, includeResumed: false, limit });
  }

  irreversibleEffects({ context, stopId } = {}) {
    return this.getStop({ context, stopId }).irreversibleEffects;
  }

  getAudit({ context, stopId } = {}) {
    const stop = this.#requireStop(stopId);
    if (!this.#canViewStop(context, stop)) fail('emergency/not-found', 'emergency stop not found', 404, { stopId: stop.id });
    return this.db.prepare('SELECT id, seq, at, event, actor_account_id, actor_user_id, detail_json FROM emergency_stop_events WHERE stop_id = ? ORDER BY seq')
      .all(stop.id)
      .map((row) => ({ id: row.id, seq: row.seq, at: row.at, event: row.event, actorAccountId: row.actor_account_id, actorUserId: row.actor_user_id, detail: parseJson(row.detail_json, {}) }));
  }

  // ----- dispatch gate (pure DB reads) -------------------------------------------------

  #blockersForPairs(pairs, isPaid) {
    if (!pairs.length) return [];
    const clauses = pairs.map(() => '(f.scope_kind = ? AND f.scope_id = ?)').join(' OR ');
    const params = pairs.flatMap((pair) => [pair.kind, pair.id]);
    const rows = this.db.prepare(`SELECT s.*, f.scope_kind AS freeze_kind, f.scope_id AS freeze_id
        FROM emergency_stops s JOIN emergency_freeze_scopes f ON f.stop_id = s.id
        WHERE s.status IN ('requested','confirmed') AND (${clauses})`).all(...params);
    const blockers = new Map();
    for (const row of rows) {
      if (row.freeze_mode === 'paid_only' && !isPaid) continue;
      if (blockers.has(row.id)) continue;
      blockers.set(row.id, {
        stopId: row.id,
        control: row.control,
        status: row.status,
        scope: { type: row.scope_type, id: row.scope_id },
        freezeMode: row.freeze_mode,
        freezeScope: { kind: row.freeze_kind, id: row.freeze_id },
        requestedAt: row.requested_at,
        reason: row.reason ?? null,
      });
    }
    return [...blockers.values()];
  }

  #agentIdsForPrompt(run) {
    const ids = new Set();
    const ctx = parseJson(run.context_json, {});
    const meta = parseJson(run.metadata_json, {});
    if (isRecord(ctx) && typeof ctx.agentId === 'string' && ctx.agentId) ids.add(ctx.agentId);
    if (isRecord(meta) && typeof meta.agentId === 'string' && meta.agentId) ids.add(meta.agentId);
    const rows = this.db.prepare(`SELECT agent_id FROM agent_assignments
        WHERE status = 'assigned' AND (task_ref = ? OR (task_ref IS NOT NULL AND task_ref = ?))`)
      .all(run.id, run.work_item_id ?? null);
    for (const row of rows) ids.add(row.agent_id);
    return [...ids];
  }

  /** Active freeze blockers covering one prompt run. */
  dispatchBlockersForPromptRun(promptRunId) {
    const run = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptRunId);
    if (!run) return [];
    const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(run.project_id);
    if (!project) return [];
    const pairs = [
      { kind: 'project', id: run.project_id },
      { kind: 'workspace', id: project.workspace_id },
      { kind: 'task', id: run.id },
    ];
    if (run.work_item_id) pairs.push({ kind: 'task', id: run.work_item_id });
    for (const agentId of this.#agentIdsForPrompt(run)) pairs.push({ kind: 'agent', id: agentId });
    return this.#blockersForPairs(pairs, isPaidPromptRun(run));
  }

  /** Active freeze blockers covering one goal. */
  dispatchBlockersForGoal(goalId) {
    const goal = this.db.prepare('SELECT * FROM goals WHERE id = ?').get(goalId);
    if (!goal) return [];
    const pairs = [
      { kind: 'workspace', id: goal.workspace_id },
      { kind: 'task', id: goal.id },
    ];
    if (goal.project_id) pairs.push({ kind: 'project', id: goal.project_id });
    const attached = this.db.prepare(`SELECT pr.* FROM goal_attachments ga JOIN prompt_runs pr ON pr.id = ga.prompt_run_id
        WHERE ga.goal_id = ? AND ga.detached_at IS NULL`).all(goal.id);
    for (const run of attached) {
      for (const agentId of this.#agentIdsForPrompt(run)) pairs.push({ kind: 'agent', id: agentId });
    }
    return this.#blockersForPairs(pairs, Number(goal.budget_limit_usd) > 0);
  }

  /**
   * Pure dispatch check for dispatchers / HTTP pre-checks. Accepts promptRunId, goalId
   * or explicit scope ids (workspaceId, projectId, agentId, taskId/workItemId) plus
   * `paid` for the paid-only freeze semantics.
   */
  checkDispatch(input = {}) {
    if (!isRecord(input)) fail('emergency/invalid-input', 'checkDispatch input must be an object', 400);
    let blockers = [];
    if (input.promptRunId) {
      blockers = this.dispatchBlockersForPromptRun(idText(input.promptRunId, 'promptRunId'));
    } else if (input.goalId) {
      blockers = this.dispatchBlockersForGoal(idText(input.goalId, 'goalId'));
    } else {
      const pairs = [];
      if (input.workspaceId) pairs.push({ kind: 'workspace', id: idText(input.workspaceId, 'workspaceId') });
      if (input.projectId) {
        const projectId = idText(input.projectId, 'projectId');
        pairs.push({ kind: 'project', id: projectId });
        if (!input.workspaceId) {
          const project = this.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(projectId);
          if (project) pairs.push({ kind: 'workspace', id: project.workspace_id });
        }
      }
      if (input.agentId) pairs.push({ kind: 'agent', id: idText(input.agentId, 'agentId') });
      if (input.workItemId) pairs.push({ kind: 'task', id: idText(input.workItemId, 'workItemId') });
      if (input.taskId) pairs.push({ kind: 'task', id: idText(input.taskId, 'taskId') });
      blockers = this.#blockersForPairs(pairs, input.paid === true);
    }
    return {
      allowed: blockers.length === 0,
      blockers,
      checkedAt: this.#nowIso(),
    };
  }

  /** Throwing form of checkDispatch for dispatch paths. */
  assertDispatchAllowed(input = {}) {
    const result = this.checkDispatch(input);
    if (!result.allowed) {
      fail('emergency/dispatch-frozen', 'dispatch is frozen by an active emergency stop', 409, {
        blockers: result.blockers,
      });
    }
    return result;
  }
}

export default EmergencyControlService;

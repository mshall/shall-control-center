// V6.4 §5 — central resource authorization core for verified account/session principals.
//
// Security model (this file is additive; no HTTP middleware is changed here):
//  * A principal is ALWAYS derived from a live first-party session row in the DB
//    (`shall_account_sessions` → `shall_accounts` → `users` → active normalized
//    memberships/roles). Caller-supplied principal fields (accountId, userId, email,
//    roles, isOwner, ownerId, ...) are never trusted for an authorization decision.
//  * `authenticateRequest({headers})` delegates to AccountMigrationService, which rejects
//    every self-asserted identity header and accepts only `Authorization: Bearer <token>`.
//    The core also refuses a bare principal object that has no live session.
//  * Every public decision ({authorize, check, paginate, count, search, execution target})
//    reloads the session row, the account/user status and the normalized memberships/roles
//    from the DB. There is no long-lived permission cache: revoking a session, suspending an
//    account or revoking/downgrading a membership takes effect on the very next call, with
//    the same in-memory context object.
//  * Access is granted only through: (a) an active membership in the resource's OWN
//    organization with a role allowed to perform the action, (b) an explicit, least-privilege
//    share grant from the injected `shareProvider` (no share table exists in this repo), or
//    (c) recorded ownership (device.user_id, personal-memory created_by). Resource rows are
//    reached through their parents: workspace → project → conversation/prompt/queue/game/
//    artifact/memory/work_item/goal; approvals resolve their `scope`/`scope_id` target.
//    A missing membership, an archived/deleted resource or a revoked membership/device is
//    denied (fail closed). Cross-tenant ID guesses are reported as 404.
//  * `org_owner` is the organization owner. `org_admin` and the other roles are membership
//    roles with narrower action sets (see AUTHZ_ROLE_ACTIONS). `users.role` / platformRole is
//    display data and is never a grant here. An org admin cannot perform owner-only actions
//    (share, cost) unless their active membership explicitly has the org_owner role.
//  * Workspace archive markers live in `workforce_settings` under the workspaceLifecycle key;
//    a corrupt/unreadable state is treated as "everything archived" (deny all).
//  * List/count/paginate/search helpers filter the full authorized collection BEFORE counting
//    and slicing, so totals and page windows never include another account's rows.
//  * `legacyBootstrapContext` exists only for explicitly opted-in legacy-owner migration code.
//    It requires the literal LEGACY_MIGRATION_EXPLICIT purpose plus an ALREADY existing active
//    account and active legacy org_owner membership. It never creates a user/account/
//    membership/session and it is read-only (no first-user-admin, no automatic ownership).
import { AccountMigrationService, AccountMigrationError } from './accountMigration.js';
import { WORKSPACE_LIFECYCLE_STATE_KEY } from './workspaceLifecycle.js';

export class PrincipalAuthorizationError extends Error {
  constructor(code, message, status = 403, details = {}) {
    super(message);
    this.name = 'PrincipalAuthorizationError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 403, details = {}) => {
  throw new PrincipalAuthorizationError(code, message, status, details);
};

function wrapAccountError(error) {
  if (error instanceof PrincipalAuthorizationError) return error;
  if (error instanceof AccountMigrationError) {
    return new PrincipalAuthorizationError(error.code, error.message, error.status, error.details ?? {});
  }
  return error;
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The only literal that unlocks the restricted legacy-owner migration context. */
export const LEGACY_MIGRATION_EXPLICIT = 'explicit-legacy-owner-migration';

export const AUTHZ_ACTIONS = Object.freeze([
  'read', 'write', 'delete', 'execute', 'approve', 'manage', 'share', 'export', 'cost',
]);

/** Resource types understood by authorize()/check(). */
export const AUTHZ_RESOURCE_TYPES = Object.freeze([
  'workspace', 'project', 'conversation', 'prompt', 'queue', 'game', 'artifact',
  'approval', 'device', 'memory', 'work_item', 'goal', 'search', 'cost', 'export',
]);

/** Only these resource types can be the target of an injected explicit share grant. */
export const AUTHZ_SHAREABLE_RESOURCE_TYPES = Object.freeze([
  'workspace', 'project', 'conversation', 'prompt', 'queue', 'game', 'artifact', 'memory', 'device',
]);

/** Membership roles from the normalized account tables and the actions each role may perform. */
export const AUTHZ_ROLE_ACTIONS = Object.freeze({
  org_owner: Object.freeze(['read', 'write', 'delete', 'execute', 'approve', 'manage', 'share', 'export', 'cost']),
  org_admin: Object.freeze(['read', 'write', 'delete', 'execute', 'approve', 'manage', 'export']),
  engineering_director: Object.freeze(['read', 'write', 'execute', 'approve', 'manage']),
  project_admin: Object.freeze(['read', 'write', 'delete', 'execute', 'approve', 'manage']),
  engineer: Object.freeze(['read', 'write', 'execute']),
  reviewer: Object.freeze(['read', 'approve']),
  deployment_approver: Object.freeze(['read', 'approve']),
  observer: Object.freeze(['read']),
});

const ROLE_ACTION_SETS = new Map(
  Object.entries(AUTHZ_ROLE_ACTIONS).map(([role, actions]) => [role, new Set(actions)]),
);
const ACTION_SET = new Set(AUTHZ_ACTIONS);

/** True when a normalized membership role permits an action. Unknown roles permit nothing. */
export function roleCan(role, action) {
  const set = ROLE_ACTION_SETS.get(role);
  return Boolean(set && set.has(action));
}

export const AUTHZ_DEFAULT_PAGE_SIZE = 50;
export const AUTHZ_MAX_PAGE_SIZE = 500;

// A resource's lifecycle is "archived" when these status markers are present. Unknown status
// values are treated as active (e.g. project 'active', game 'concept'); only explicit archive/
// deletion/revocation markers deny. The real authority for workspace archiving is the
// workspaceLifecycle state key (checked separately).
const ARCHIVED_STATUS = new Set(['archived', 'deleted', 'revoked']);
const MEMORY_REVOKED_STATUS = new Set(['deleted', 'rejected', 'expired']);

const APPROVAL_SCOPE_TYPES = Object.freeze({
  project: 'project',
  workspace: 'workspace',
  conversation: 'conversation',
  prompt: 'prompt',
  prompt_run: 'prompt',
  queue: 'prompt',
  game: 'game',
  artifact: 'artifact',
  device: 'device',
  memory: 'memory',
  task: 'work_item',
  work_item: 'work_item',
  goal: 'goal',
  organization: 'organization',
  org: 'organization',
  tenant: 'tenant',
});

const APPROVAL_STEP_SCOPES = new Set(['step', 'criterion']);

/**
 * Map each criterion id to the goals whose CURRENT revision defines it.
 * A criterion id is only unique inside one goal, so the index keeps every
 * match: resolution treats 0 (unlinked) and >1 (ambiguous) as unresolvable.
 */
function criterionGoalIndex(db) {
  const map = new Map();
  let rows;
  try {
    rows = db.prepare(`SELECT g.id AS goal_id, r.content_json FROM goals g
      JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision`).all();
  } catch { return map; }
  for (const row of rows) {
    let content = null;
    try { content = JSON.parse(row.content_json); } catch { continue; }
    const criteria = Array.isArray(content?.acceptanceCriteria) ? content.acceptanceCriteria : [];
    for (const criterion of criteria) {
      if (!criterion || typeof criterion !== 'object' || typeof criterion.id !== 'string' || !criterion.id) continue;
      const ids = map.get(criterion.id) ?? [];
      if (!ids.includes(row.goal_id)) ids.push(row.goal_id);
      map.set(criterion.id, ids);
    }
  }
  return map;
}

/** Resolve a step/criterion approval row to one exact goal via the index. */
function approvalStepTarget(row, index) {
  const scope = String(row?.scope ?? '').trim().toLowerCase();
  const scopeId = row?.scope_id;
  if (!APPROVAL_STEP_SCOPES.has(scope)) return null;
  if (typeof scopeId !== 'string' || !scopeId) return null;
  const goalIds = index.get(scopeId) ?? [];
  if (goalIds.length !== 1) return null;
  return { kind: 'resource', type: 'goal', id: goalIds[0] };
}

// Canonical set key for each base (non aggregate) resource type.
const SET_KEY_BY_TYPE = Object.freeze({
  workspace: 'workspaces',
  project: 'projects',
  conversation: 'conversations',
  prompt: 'prompts',
  queue: 'prompts',
  game: 'games',
  artifact: 'artifacts',
  approval: 'approvals',
  device: 'devices',
  memory: 'memories',
  work_item: 'workItems',
  goal: 'goals',
  cost: 'costEvents',
});

const SEARCH_SET_KEY = Object.freeze({
  workspace: 'workspaces',
  project: 'projects',
  conversation: 'conversations',
  prompt: 'prompts',
  queue: 'prompts',
  game: 'games',
  artifact: 'artifacts',
  approval: 'approvals',
  memory: 'memories',
  work_item: 'workItems',
  goal: 'goals',
  device: 'devices',
});

const LIST_CONFIG = Object.freeze({
  workspace: { table: 'workspaces', order: 'created_at ASC, id ASC' },
  project: { table: 'projects', order: 'created_at DESC, id ASC' },
  conversation: { table: 'conversations', order: 'updated_at DESC, id ASC' },
  prompt: { table: 'prompt_runs', order: 'created_at DESC, rowid DESC' },
  queue: { table: 'prompt_runs', order: 'created_at DESC, rowid DESC' },
  game: { table: 'game_projects', order: 'created_at DESC, id ASC' },
  artifact: { table: 'artifacts', order: 'updated_at DESC, id ASC' },
  approval: { table: 'approvals', order: 'id ASC' },
  device: { table: 'devices', order: 'id ASC' },
  memory: { table: 'memory_entries', order: 'updated_at DESC, id ASC' },
  work_item: { table: 'work_items', order: 'created_at DESC, id ASC' },
  goal: { table: 'goals', order: 'created_at DESC, id ASC' },
  cost: { table: 'game_cost_events', order: 'created_at DESC, id ASC' },
});

const LISTABLE_TYPES = new Set(Object.keys(LIST_CONFIG));

function requireId(value, field = 'id') {
  if (typeof value !== 'string') fail('authz/invalid-request', `${field} must be a non-empty string`, 400, { field });
  const id = value.trim();
  if (!id || id.length > 500) fail('authz/invalid-request', `${field} must be 1-500 characters`, 400, { field });
  if (/[\u0000-\u001f\u007f]/.test(id)) fail('authz/invalid-request', `${field} must not contain control characters`, 400, { field });
  return id;
}

function pageParams(limit, offset) {
  const lim = limit === undefined ? AUTHZ_DEFAULT_PAGE_SIZE : limit;
  const off = offset === undefined ? 0 : offset;
  if (!Number.isInteger(lim) || lim < 1 || lim > AUTHZ_MAX_PAGE_SIZE) {
    fail('authz/invalid-request', `limit must be an integer between 1 and ${AUTHZ_MAX_PAGE_SIZE}`, 400, { field: 'limit' });
  }
  if (!Number.isInteger(off) || off < 0) {
    fail('authz/invalid-request', 'offset must be a non-negative integer', 400, { field: 'offset' });
  }
  return { limit: lim, offset: off };
}

function approvalTarget(row) {
  const scope = String(row?.scope ?? '').trim().toLowerCase();
  const scopeId = row?.scope_id;
  if (!scope || typeof scopeId !== 'string' || !scopeId) return null;
  const type = APPROVAL_SCOPE_TYPES[scope];
  if (!type) return null;
  if (type === 'tenant') return { kind: 'tenant', tenantId: scopeId };
  return { kind: 'resource', type, id: scopeId };
}

function emptySets() {
  return {
    organizationIds: new Set(),
    workspaces: new Set(),
    projects: new Set(),
    conversations: new Set(),
    prompts: new Set(),
    games: new Set(),
    artifacts: new Set(),
    memories: new Set(),
    devices: new Set(),
    approvals: new Set(),
    workItems: new Set(),
    goals: new Set(),
    repositories: new Set(),
    costEvents: new Set(),
  };
}

/**
 * Central authorization core. One instance per DB handle (stateless across calls: every
 * decision re-reads session/account/membership rows; share grants are re-read from the
 * injected provider).
 *
 * @param db a @shall/shall-store handle (real SQLite, migrated to at least 0062/0063).
 * @param {object} [opts]
 * @param {AccountMigrationService} [opts.accountMigration] existing service (uses its clock).
 * @param {() => Date|number} [opts.now] injectable clock (defaults to the account service clock).
 * @param {(req: {accountId: string, userId: string, now: Date}) => Array<ShareGrant>} [opts.shareProvider]
 *        explicit share grants for this account. Grant shape:
 *        `{accountId, resourceType, resourceId, actions: string[], expiresAt?, revokedAt?}`.
 *        A grant only covers its target and descendants reachable through the resource
 *        hierarchy (workspace → its active projects/conversations/prompts/games/artifacts/
 *        memories). It never implies membership, and only the listed actions are granted.
 * @param {(sessionRow: object) => boolean} [opts.isSessionLocked]
 *        optional trusted lock check for the DB session row (e.g. an in-memory lock store).
 */
export class PrincipalAuthorizationService {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('authz/invalid-store', 'PrincipalAuthorizationService requires a store handle', 500);
    }
    const opts = isRecord(options) ? options : {};
    this.db = db;
    this.accountMigration = opts.accountMigration instanceof AccountMigrationService
      ? opts.accountMigration
      : new AccountMigrationService(db, { now: typeof opts.now === 'function' ? () => new Date(this.#clockMs(opts.now)) : undefined });
    if (this.accountMigration.db !== db) {
      fail('authz/invalid-store', 'accountMigration must be bound to the same store handle', 500);
    }
    const fallbackClock = typeof this.accountMigration.clock === 'function'
      ? () => new Date(this.accountMigration.clock())
      : () => new Date();
    this._clock = typeof opts.now === 'function' ? opts.now : fallbackClock;
    if (opts.shareProvider !== undefined && opts.shareProvider !== null && typeof opts.shareProvider !== 'function') {
      fail('authz/invalid-share-provider', 'shareProvider must be a function', 500);
    }
    this.shareProvider = typeof opts.shareProvider === 'function' ? opts.shareProvider : null;
    if (opts.isSessionLocked !== undefined && opts.isSessionLocked !== null && typeof opts.isSessionLocked !== 'function') {
      fail('authz/invalid-lock-checker', 'isSessionLocked must be a function', 500);
    }
    this.isSessionLocked = typeof opts.isSessionLocked === 'function' ? opts.isSessionLocked : null;
  }

  // ---------------------------------------------------------------------------------------
  // Authentication: principal/context is always DB-derived.
  // ---------------------------------------------------------------------------------------

  /**
   * Reject self-asserted identity headers and require a valid first-party Bearer session.
   * Returns a DB-derived context `{kind:'session', principal, session}` usable with authorize().
   */
  authenticateRequest(input = {}) {
    let resolved;
    try {
      resolved = this.accountMigration.authenticateRequest(input);
    } catch (error) {
      throw wrapAccountError(error);
    }
    this.#assertSessionRow(resolved.session?.id, resolved.principal?.accountId);
    return Object.freeze({ kind: 'session', principal: resolved.principal, session: resolved.session });
  }

  /**
   * Resolve a first-party session token into a fresh DB-derived context. Slides idle expiry
   * through AccountMigrationService (authorization checks themselves never extend a session).
   */
  resolveSession(token) {
    let resolved;
    try {
      resolved = this.accountMigration.resolveSession(token);
    } catch (error) {
      throw wrapAccountError(error);
    }
    this.#assertSessionRow(resolved.session?.id, resolved.principal?.accountId);
    return Object.freeze({ kind: 'session', principal: resolved.principal, session: resolved.session });
  }

  /**
   * Restricted legacy-owner context for explicitly opted-in migration code ONLY.
   * Requires the literal purpose + an already-existing active account for an active legacy
   * org_owner (users.role + org_members in the same tenant). Never writes any row.
   * Contexts built here are read-only and their membership roles still come from the DB.
   */
  legacyBootstrapContext(input = {}) {
    if (!isRecord(input) || input.purpose !== LEGACY_MIGRATION_EXPLICIT) {
      fail('authz/legacy-bootstrap-denied', 'legacy bootstrap requires the explicit migration purpose', 403);
    }
    let ownerUserId;
    try {
      ownerUserId = requireId(input.ownerUserId, 'ownerUserId');
    } catch {
      fail('authz/legacy-bootstrap-denied', 'an active legacy organization owner is required', 403);
    }
    const context = this.#legacyOwnerContext(ownerUserId);
    return Object.freeze({ kind: 'legacy-bootstrap', purpose: LEGACY_MIGRATION_EXPLICIT, accountId: context.accountId, userId: context.userId });
  }

  // ---------------------------------------------------------------------------------------
  // Single-resource authorization
  // ---------------------------------------------------------------------------------------

  /** Throwing authorization check. Returns `{allowed:true, type, id, action}` on success. */
  authorize(context, request = {}) {
    const actor = this.#actorForContext(context);
    return this.#authorizeActor(actor, request);
  }

  /** Non-throwing variant: denial returns `{allowed:false, code, status, message}`. */
  check(context, request = {}) {
    try {
      return this.authorize(context, request);
    } catch (error) {
      if (error instanceof PrincipalAuthorizationError) {
        if (error.code === 'authz/invalid-request') throw error;
        return { allowed: false, code: error.code, status: error.status, message: error.message };
      }
      throw error;
    }
  }

  /** Convenience boolean wrapper around check(). */
  can(context, request = {}) {
    return this.check(context, request).allowed === true;
  }

  // ---------------------------------------------------------------------------------------
  // List / count / paginate — filter the authorized collection first, then count and slice.
  // ---------------------------------------------------------------------------------------

  /**
   * Sorted ids the context may access for a resource type and action. Useful to build an
   * `id IN (...)` filter for a custom query BEFORE counting or paginating.
   */
  accessibleIds(context, options = {}) {
    const opts = isRecord(options) ? options : {};
    const type = String(opts.type ?? '').trim().toLowerCase();
    if (type === 'search' || type === 'export' || !LISTABLE_TYPES.has(type)) {
      fail('authz/invalid-request', `accessibleIds does not support type ${JSON.stringify(opts.type)}`, 400, { field: 'type' });
    }
    const action = this.#normalizeAction(opts.action);
    const actor = this.#actorForContext(context);
    const sets = this.#setsForListType(actor, type, action);
    const key = type === 'cost' ? 'costEvents' : SET_KEY_BY_TYPE[type];
    return [...sets[key]].sort();
  }

  /** Count only rows the context may access for the action (filter applied before count). */
  countAccessible(context, options = {}) {
    const opts = isRecord(options) ? options : {};
    const actor = this.#actorForContext(context);
    const type = this.#requireListType(opts.type);
    const action = this.#normalizeAction(opts.action);
    return this.#accessibleRows(actor, type, action).length;
  }

  /**
   * Filter the full authorized collection for `type` first, then compute total and slice the
   * requested page. Unauthorized/archived rows never affect total, offset or page contents.
   */
  paginateAccessible(context, options = {}) {
    const opts = isRecord(options) ? options : {};
    const actor = this.#actorForContext(context);
    const type = this.#requireListType(opts.type);
    const action = this.#normalizeAction(opts.action);
    const { limit, offset } = pageParams(opts.limit, opts.offset);
    const rows = this.#accessibleRows(actor, type, action);
    const total = rows.length;
    const items = rows.slice(offset, offset + limit);
    return { type, action, items, total, limit, offset, hasMore: offset + items.length < total };
  }

  /** Per-type authorized counts for one action (each count is computed after filtering). */
  summary(context, options = {}) {
    const opts = isRecord(options) ? options : {};
    const action = this.#normalizeAction(opts.action);
    const actor = this.#actorForContext(context);
    const sets = this.#accessibleSets(actor, action);
    return {
      workspace: sets.workspaces.size,
      project: sets.projects.size,
      conversation: sets.conversations.size,
      prompt: sets.prompts.size,
      queue: sets.prompts.size,
      game: sets.games.size,
      artifact: sets.artifacts.size,
      approval: sets.approvals.size,
      device: sets.devices.size,
      memory: sets.memories.size,
      work_item: sets.workItems.size,
      goal: sets.goals.size,
    };
  }

  // ---------------------------------------------------------------------------------------
  // Search aggregates — only authorized items participate in filtering/counting/paging.
  // ---------------------------------------------------------------------------------------

  /**
   * Id sets a search across everything the actor may read must be constrained by.
   * Cost rows (owner-only capability) are intentionally excluded from searchScope; use
   * countAccessible/paginateAccessible({type:'cost', action:'cost'}) for those.
   */
  searchScope(context, options = {}) {
    const opts = isRecord(options) ? options : {};
    if (opts.action !== undefined && opts.action !== 'read') {
      fail('authz/invalid-request', 'search only supports the read action', 400, { field: 'action' });
    }
    const actor = this.#actorForContext(context);
    const sets = this.#accessibleSets(actor, 'read');
    return {
      organizationIds: [...sets.organizationIds].sort(),
      workspaceIds: [...sets.workspaces].sort(),
      projectIds: [...sets.projects].sort(),
      conversationIds: [...sets.conversations].sort(),
      promptIds: [...sets.prompts].sort(),
      gameIds: [...sets.games].sort(),
      artifactIds: [...sets.artifacts].sort(),
      memoryIds: [...sets.memories].sort(),
      approvalIds: [...sets.approvals].sort(),
      deviceIds: [...sets.devices].sort(),
      workItemIds: [...sets.workItems].sort(),
      goalIds: [...sets.goals].sort(),
    };
  }

  /**
   * Filter mixed `{type, id}` search results to the ones this context may read. Computes the
   * authorized sets once; unknown types/ids are dropped (never thrown as a leak).
   */
  filterSearchResults(context, items, options = {}) {
    const opts = isRecord(options) ? options : {};
    if (!Array.isArray(items)) fail('authz/invalid-request', 'items must be an array', 400, { field: 'items' });
    if (opts.action !== undefined && opts.action !== 'read') {
      fail('authz/invalid-request', 'search only supports the read action', 400, { field: 'action' });
    }
    const actor = this.#actorForContext(context);
    const sets = this.#accessibleSets(actor, 'read');
    const allowed = [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const type = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
      const key = SEARCH_SET_KEY[type];
      const id = typeof item.id === 'string' ? item.id : null;
      if (key && id && sets[key].has(id)) allowed.push(item);
    }
    return allowed;
  }

  /** Filter first, then compute total and slice the page. */
  paginateSearchResults(context, items, options = {}) {
    const opts = isRecord(options) ? options : {};
    const { limit, offset } = pageParams(opts.limit, opts.offset);
    const filtered = this.filterSearchResults(context, items, { action: opts.action });
    const total = filtered.length;
    const page = filtered.slice(offset, offset + limit);
    return { type: 'search', items: page, total, limit, offset, hasMore: offset + page.length < total };
  }

  // ---------------------------------------------------------------------------------------
  // Execution target coherence
  // ---------------------------------------------------------------------------------------

  /**
   * Assert that an execution target (projectId) belongs to the named authorized workspace
   * for the action (default 'execute'), and that any named prompt/conversation/game child
   * belongs to that same project. A project from a different workspace is refused even when
   * the caller happens to have access to both workspaces.
   */
  assertExecutionTarget(context, options = {}) {
    const opts = isRecord(options) ? options : {};
    const actor = this.#actorForContext(context);
    const workspaceId = requireId(opts.workspaceId, 'workspaceId');
    const projectId = requireId(opts.projectId, 'projectId');
    const action = this.#normalizeAction(opts.action === undefined ? 'execute' : opts.action);
    const project = this.db.prepare('SELECT id, workspace_id, status FROM projects WHERE id = ?').get(projectId);
    if (!project) fail('authz/not-found', 'project not found for this principal', 404, { projectId });
    if (project.workspace_id !== workspaceId) {
      fail('authz/project-workspace-mismatch', 'projectId does not belong to the authorized workspaceId', 409, { workspaceId, projectId });
    }
    this.#authorizeActor(actor, { type: 'workspace', id: workspaceId, action });
    this.#authorizeActor(actor, { type: 'project', id: projectId, action });

    const checkChild = (type, rawId, field, expected) => {
      if (rawId === undefined || rawId === null || rawId === '') return;
      const id = requireId(rawId, field);
      const table = type === 'prompt' ? 'prompt_runs' : type === 'conversation' ? 'conversations' : 'game_projects';
      const row = this.db.prepare(`SELECT id, project_id${type === 'prompt' ? ', conversation_id' : ''} FROM ${table} WHERE id = ?`).get(id);
      if (!row) fail('authz/not-found', `${type} not found for this principal`, 404, { [field]: id });
      if (row.project_id !== projectId) {
        fail('authz/execution-target-mismatch', `${field} does not belong to projectId`, 409, { [field]: id, projectId });
      }
      if (expected !== undefined && expected !== null && row.conversation_id !== expected) {
        fail('authz/execution-target-mismatch', 'promptId does not belong to conversationId', 409, { [field]: id, conversationId: expected });
      }
      this.#authorizeActor(actor, { type, id, action });
    };
    const conversationId = opts.conversationId === undefined || opts.conversationId === null || opts.conversationId === ''
      ? undefined
      : requireId(opts.conversationId, 'conversationId');
    checkChild('conversation', conversationId, 'conversationId');
    checkChild('prompt', opts.promptId, 'promptId', conversationId);
    checkChild('game', opts.gameId, 'gameId');

    return { allowed: true, type: 'execution-target', workspaceId, projectId, action };
  }

  // =======================================================================================
  // Internals
  // =======================================================================================

  #clockMs(fn) {
    const value = fn();
    const ms = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : NaN);
    if (!Number.isFinite(ms)) fail('authz/invalid-clock', 'now must return a valid Date or epoch milliseconds', 500);
    return ms;
  }

  #nowMs() {
    return this.#clockMs(this._clock);
  }

  // ----- session/context validation ------------------------------------------------------

  #assertSessionRow(sessionId, expectedAccountId = null) {
    if (typeof sessionId !== 'string' || !sessionId) fail('session/invalid', 'a valid first-party session is required', 401);
    const row = this.db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(sessionId);
    if (!row) fail('session/invalid', 'first-party session is not valid', 401);
    if (expectedAccountId && row.account_id !== expectedAccountId) {
      fail('session/invalid', 'session and principal do not match', 401);
    }
    if (row.revoked_at) fail('session/revoked', 'first-party session was revoked', 401, { sessionId: row.id });
    if (row.locked_at !== undefined && row.locked_at !== null) {
      fail('session/locked', 'first-party session is locked; fresh re-authentication is required', 401, { sessionId: row.id });
    }
    const nowMs = this.#nowMs();
    if (nowMs >= Date.parse(row.absolute_expires_at)) {
      fail('session/expired-absolute', 'first-party session reached its absolute expiry', 401, { sessionId: row.id });
    }
    if (nowMs >= Date.parse(row.idle_expires_at)) {
      fail('session/expired-idle', 'first-party session reached its idle expiry', 401, { sessionId: row.id });
    }
    if (this.isSessionLocked) {
      let locked = true;
      try { locked = this.isSessionLocked(row) === true; } catch { locked = true; }
      if (locked) fail('session/locked', 'first-party session is locked; fresh re-authentication is required', 401, { sessionId: row.id });
    }
    return row;
  }

  #legacyOwnerContext(ownerUserId) {
    const user = this.db.prepare('SELECT id, tenant_id, role, status FROM users WHERE id = ?').get(ownerUserId);
    if (!user || user.status !== 'active' || user.role !== 'org_owner') {
      fail('authz/legacy-bootstrap-denied', 'an active legacy organization owner is required', 403);
    }
    const account = this.db.prepare('SELECT id, user_id, status FROM shall_accounts WHERE user_id = ?').get(ownerUserId);
    if (!account || account.user_id !== ownerUserId || account.status !== 'active') {
      fail('authz/legacy-bootstrap-denied', 'an existing active account for the legacy owner is required (it is never created implicitly)', 403);
    }
    const ownerMembership = this.db.prepare(`SELECT 1 AS ok FROM org_members m
      JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = ? AND m.org_role = 'org_owner' AND o.tenant_id = ? LIMIT 1`).get(ownerUserId, user.tenant_id);
    if (!ownerMembership) {
      fail('authz/legacy-bootstrap-denied', 'an active legacy org_owner membership in the owner tenant is required', 403);
    }
    return { accountId: account.id, userId: ownerUserId };
  }

  #actorForContext(context) {
    if (!isRecord(context)) {
      fail('authz/context-required', 'a server-resolved authorization context is required', 401);
    }
    if (context.kind === 'legacy-bootstrap') {
      if (context.purpose !== LEGACY_MIGRATION_EXPLICIT) {
        fail('authz/legacy-bootstrap-denied', 'legacy bootstrap requires the explicit migration purpose', 403);
      }
      const userId = typeof context.userId === 'string' ? context.userId : '';
      const accountId = typeof context.accountId === 'string' ? context.accountId : '';
      if (!userId || !accountId) fail('authz/legacy-bootstrap-denied', 'legacy bootstrap context is incomplete', 403);
      const known = this.#legacyOwnerContext(userId);
      if (known.accountId !== accountId) fail('authz/legacy-bootstrap-denied', 'legacy bootstrap account mismatch', 403);
      const principal = this.#principalForAccount(accountId);
      return this.#buildActor(principal, { kind: 'legacy-bootstrap', purpose: LEGACY_MIGRATION_EXPLICIT });
    }
    const sessionId = context.session && typeof context.session === 'object' ? context.session.id : null;
    if (typeof sessionId !== 'string' || !sessionId) {
      fail('authz/context-required', 'a live first-party session is required; a bare principal object is not trusted', 401);
    }
    const expected = context.principal && typeof context.principal.accountId === 'string' ? context.principal.accountId : null;
    const row = this.#assertSessionRow(sessionId, expected);
    const principal = this.#principalForAccount(row.account_id);
    return this.#buildActor(principal, { kind: 'session', sessionId: row.id });
  }

  #principalForAccount(accountId) {
    try {
      return this.accountMigration.principalForAccount(accountId);
    } catch (error) {
      throw wrapAccountError(error);
    }
  }

  #buildActor(principal, extra) {
    const tenantOrganizations = new Set(
      this.db.prepare('SELECT id FROM organizations WHERE tenant_id = ?').all(principal.tenantId).map((r) => r.id),
    );
    const rolesByOrg = new Map();
    const memberships = Array.isArray(principal.memberships) ? principal.memberships : [];
    for (const membership of memberships) {
      if (!membership || membership.status !== 'active') continue;
      if (!tenantOrganizations.has(membership.organizationId)) continue; // cross-tenant rows never grant
      const roles = Array.isArray(membership.roles)
        ? membership.roles.filter((role) => typeof role === 'string' && role.length > 0)
        : [];
      rolesByOrg.set(membership.organizationId, new Set(roles));
    }
    return {
      kind: extra.kind,
      accountId: principal.accountId,
      userId: principal.userId,
      tenantId: principal.tenantId,
      platformRole: principal.platformRole ?? null,
      rolesByOrg,
      organizationIds: [...rolesByOrg.keys()],
      sessionId: extra.sessionId ?? null,
      purpose: extra.purpose ?? null,
      nowMs: this.#nowMs(),
    };
  }

  #orgIdsForAction(actor, action) {
    const out = [];
    for (const [organizationId, roles] of actor.rolesByOrg) {
      for (const role of roles) {
        if (roleCan(role, action)) { out.push(organizationId); break; }
      }
    }
    return out;
  }

  // ----- workspace archive state ---------------------------------------------------------

  #workspaceState() {
    let row;
    try {
      row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_LIFECYCLE_STATE_KEY);
    } catch {
      return { ok: false, archived: new Set() };
    }
    if (!row) return { ok: true, archived: new Set() };
    let parsed;
    try { parsed = JSON.parse(row.value_json); } catch { return { ok: false, archived: new Set() }; }
    if (!isRecord(parsed)) return { ok: false, archived: new Set() };
    const archived = parsed.archived;
    if (archived === undefined || archived === null) return { ok: true, archived: new Set() };
    if (!isRecord(archived)) return { ok: false, archived: new Set() };
    return { ok: true, archived: new Set(Object.keys(archived)) };
  }

  // ----- explicit share grants -----------------------------------------------------------

  #validShareGrants(actor, action) {
    if (!this.shareProvider) return [];
    let raw;
    try {
      raw = this.shareProvider({ accountId: actor.accountId, userId: actor.userId, now: new Date(actor.nowMs) });
    } catch {
      return []; // provider failure fails closed
    }
    if (!Array.isArray(raw)) return [];
    const grants = [];
    const seen = new Set();
    for (const grant of raw) {
      if (!isRecord(grant)) continue;
      if (grant.accountId !== actor.accountId) continue; // grants are bound to one account
      const resourceType = typeof grant.resourceType === 'string' ? grant.resourceType.trim().toLowerCase() : '';
      if (!AUTHZ_SHAREABLE_RESOURCE_TYPES.includes(resourceType)) continue;
      if (typeof grant.resourceId !== 'string' || !grant.resourceId) continue;
      if (!Array.isArray(grant.actions) || !grant.actions.includes(action)) continue;
      if (grant.revokedAt !== undefined && grant.revokedAt !== null && grant.revokedAt !== '') continue;
      if (grant.expiresAt !== undefined && grant.expiresAt !== null && grant.expiresAt !== '') {
        const expiresMs = typeof grant.expiresAt === 'number' ? grant.expiresAt : Date.parse(String(grant.expiresAt));
        if (!Number.isFinite(expiresMs) || actor.nowMs >= expiresMs) continue;
      }
      const dedupe = `${resourceType}:${grant.resourceId}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      grants.push({ resourceType, resourceId: grant.resourceId });
    }
    return grants;
  }

  // ----- authorized id sets --------------------------------------------------------------

  #accessibleSets(actor, action) {
    const sets = emptySets();
    const orgIds = new Set(this.#orgIdsForAction(actor, action));
    sets.organizationIds = orgIds;

    // Corrupt/unreadable workspace lifecycle state fails closed: nothing is accessible.
    const wsState = this.#workspaceState();
    if (!wsState.ok) return sets;
    const archivedWs = wsState.archived;

    const allWorkspaces = this.db.prepare('SELECT id, org_id FROM workspaces').all();
    const allProjects = this.db.prepare('SELECT id, workspace_id, status FROM projects').all();
    const allConversations = this.db.prepare('SELECT id, project_id, archived, deleted_at FROM conversations').all();
    const allPrompts = this.db.prepare('SELECT id, project_id, conversation_id FROM prompt_runs').all();
    const allGames = this.db.prepare('SELECT id, project_id, status FROM game_projects').all();
    const allArtifacts = this.db.prepare('SELECT id, project_id, prompt_id FROM artifacts').all();
    const allMemories = this.db.prepare('SELECT id, project_id, scope, scope_ref, status, created_by, expires_at FROM memory_entries').all();
    const allDevices = this.db.prepare('SELECT id, user_id, state, revoked_at FROM devices').all();
    const allRepositories = this.db.prepare('SELECT id, project_id FROM repositories').all();
    const allWorkItems = this.db.prepare('SELECT id, project_id, deleted_at FROM work_items').all();
    const allGoals = this.db.prepare('SELECT id, workspace_id, project_id, state, archived_at, deleted_at FROM goals').all();
    const allCostEvents = this.db.prepare('SELECT id, game_id FROM game_cost_events').all();
    const allApprovals = this.db.prepare('SELECT id, scope, scope_id FROM approvals').all();

    const wsById = new Map(allWorkspaces.map((w) => [w.id, w]));
    const projectById = new Map(allProjects.map((p) => [p.id, p]));
    const conversationById = new Map(allConversations.map((c) => [c.id, c]));
    const promptById = new Map(allPrompts.map((p) => [p.id, p]));
    const gameById = new Map(allGames.map((g) => [g.id, g]));
    const artifactById = new Map(allArtifacts.map((a) => [a.id, a]));
    const memoryById = new Map(allMemories.map((m) => [m.id, m]));
    const deviceById = new Map(allDevices.map((d) => [d.id, d]));

    const projectActive = (p) => Boolean(p) && !ARCHIVED_STATUS.has(String(p.status ?? '')) && wsById.has(p.workspace_id) && !archivedWs.has(p.workspace_id);
    const conversationActive = (c) => Boolean(c) && Number(c.archived) !== 1 && !c.deleted_at && projectActive(projectById.get(c.project_id));
    const promptActive = (p) => Boolean(p) && projectActive(projectById.get(p.project_id))
      && (!p.conversation_id || conversationActive(conversationById.get(p.conversation_id)));
    const gameActive = (g) => Boolean(g) && !ARCHIVED_STATUS.has(String(g.status ?? '')) && projectActive(projectById.get(g.project_id));
    const memoryActive = (m) => Boolean(m) && !MEMORY_REVOKED_STATUS.has(String(m.status ?? ''))
      && !(m.expires_at && Number.isFinite(Date.parse(m.expires_at)) && Date.parse(m.expires_at) <= actor.nowMs);
    const deviceActive = (d) => Boolean(d) && !d.revoked_at && String(d.state ?? '') !== 'revoked';
    const artifactParentsOk = (a) => {
      if (!a) return false;
      const prompt = a.prompt_id != null ? promptById.get(a.prompt_id) : null;
      if (a.project_id != null) {
        if (!projectActive(projectById.get(a.project_id))) return false;
        if (a.prompt_id != null) {
          if (!prompt || prompt.project_id !== a.project_id || !promptActive(prompt)) return false;
        }
        return true;
      }
      return a.prompt_id != null && Boolean(prompt) && promptActive(prompt);
    };

    // Membership seed: every non-archived workspace in an organization where a role grants
    // the action.
    for (const workspace of allWorkspaces) {
      if (orgIds.has(workspace.org_id) && !archivedWs.has(workspace.id)) sets.workspaces.add(workspace.id);
    }
    // User-owned devices: only the device's own user (never an org admin or other member).
    for (const device of allDevices) {
      if (device.user_id === actor.userId && deviceActive(device)) sets.devices.add(device.id);
    }
    // Explicit share grants: add only the named targets (their descendants follow in the
    // closure below). Grants cannot add org membership or imply unlisted actions.
    for (const grant of this.#validShareGrants(actor, action)) {
      const id = grant.resourceId;
      switch (grant.resourceType) {
        case 'workspace': if (wsById.has(id) && !archivedWs.has(id)) sets.workspaces.add(id); break;
        case 'project': if (projectActive(projectById.get(id))) sets.projects.add(id); break;
        case 'conversation': if (conversationActive(conversationById.get(id))) sets.conversations.add(id); break;
        case 'prompt':
        case 'queue': if (promptActive(promptById.get(id))) sets.prompts.add(id); break;
        case 'game': if (gameActive(gameById.get(id))) sets.games.add(id); break;
        case 'artifact': if (artifactParentsOk(artifactById.get(id))) sets.artifacts.add(id); break;
        case 'memory': if (memoryActive(memoryById.get(id))) sets.memories.add(id); break;
        case 'device': if (deviceActive(deviceById.get(id))) sets.devices.add(id); break;
        default: break;
      }
    }

    // Closure over the parent chain until no new row is admitted.
    let changed = true;
    while (changed) {
      changed = false;
      const add = (set, id) => { if (!set.has(id)) { set.add(id); changed = true; } };
      for (const project of allProjects) {
        if (!sets.projects.has(project.id) && sets.workspaces.has(project.workspace_id) && projectActive(project)) add(sets.projects, project.id);
      }
      for (const conversation of allConversations) {
        if (!sets.conversations.has(conversation.id) && sets.projects.has(conversation.project_id) && conversationActive(conversation)) add(sets.conversations, conversation.id);
      }
      for (const prompt of allPrompts) {
        if (sets.prompts.has(prompt.id) || !promptActive(prompt)) continue;
        if (sets.projects.has(prompt.project_id) || (prompt.conversation_id && sets.conversations.has(prompt.conversation_id))) add(sets.prompts, prompt.id);
      }
      for (const game of allGames) {
        if (!sets.games.has(game.id) && sets.projects.has(game.project_id) && gameActive(game)) add(sets.games, game.id);
      }
      for (const artifact of allArtifacts) {
        if (sets.artifacts.has(artifact.id) || !artifactParentsOk(artifact)) continue;
        if (artifact.project_id != null ? sets.projects.has(artifact.project_id) : sets.prompts.has(artifact.prompt_id)) add(sets.artifacts, artifact.id);
      }
      for (const repository of allRepositories) {
        if (!sets.repositories.has(repository.id) && sets.projects.has(repository.project_id)) add(sets.repositories, repository.id);
      }
      for (const memory of allMemories) {
        if (sets.memories.has(memory.id) || !memoryActive(memory)) continue;
        let ok = false;
        if (memory.project_id != null) {
          ok = sets.projects.has(memory.project_id);
        } else {
          switch (memory.scope) {
            case 'workspace': ok = sets.workspaces.has(memory.scope_ref); break;
            case 'organization': ok = orgIds.has(memory.scope_ref); break;
            case 'conversation': ok = sets.conversations.has(memory.scope_ref); break;
            case 'project': ok = sets.projects.has(memory.scope_ref); break;
            case 'repository': ok = sets.repositories.has(memory.scope_ref); break;
            // Personal/account-owned scopes: only the recorded creator user. Legacy
            // created_by='owner' does not match a real user id and is therefore denied.
            default: ok = memory.created_by === actor.userId; break;
          }
        }
        if (ok) add(sets.memories, memory.id);
      }
      for (const item of allWorkItems) {
        if (!sets.workItems.has(item.id) && sets.projects.has(item.project_id) && !item.deleted_at) add(sets.workItems, item.id);
      }
      for (const goal of allGoals) {
        if (sets.goals.has(goal.id)) continue;
        const active = !goal.archived_at && !goal.deleted_at && !ARCHIVED_STATUS.has(String(goal.state ?? ''));
        if (!active) continue;
        const ok = goal.project_id != null ? sets.projects.has(goal.project_id) : sets.workspaces.has(goal.workspace_id);
        if (ok) add(sets.goals, goal.id);
      }
    }

    for (const event of allCostEvents) if (sets.games.has(event.game_id)) sets.costEvents.add(event.id);

    let approvalCriterionIndex = null;
    for (const approval of allApprovals) {
      let target = approvalTarget(approval);
      if (!target && APPROVAL_STEP_SCOPES.has(String(approval.scope ?? '').trim().toLowerCase())) {
        if (!approvalCriterionIndex) approvalCriterionIndex = criterionGoalIndex(this.db);
        target = approvalStepTarget(approval, approvalCriterionIndex);
      }
      if (!target) continue;
      if (target.kind === 'tenant') {
        if (target.tenantId === actor.tenantId && orgIds.size > 0) sets.approvals.add(approval.id);
        continue;
      }
      if (target.type === 'organization') {
        if (sets.organizationIds.has(target.id)) sets.approvals.add(approval.id);
        continue;
      }
      const key = SEARCH_SET_KEY[target.type];
      if (key && sets[key] && sets[key].has(target.id)) sets.approvals.add(approval.id);
    }

    return sets;
  }

  // ----- list/count/paginate internals ----------------------------------------------------

  #normalizeAction(action) {
    const normalized = action === undefined ? 'read' : String(action).trim().toLowerCase();
    if (!ACTION_SET.has(normalized)) {
      fail('authz/invalid-request', `action must be one of ${AUTHZ_ACTIONS.join(', ')}`, 400, { field: 'action' });
    }
    return normalized;
  }

  #requireListType(type) {
    const normalized = typeof type === 'string' ? type.trim().toLowerCase() : '';
    if (!LISTABLE_TYPES.has(normalized)) {
      fail('authz/invalid-request', `type must be one of ${[...LISTABLE_TYPES].join(', ')}`, 400, { field: 'type' });
    }
    return normalized;
  }

  #setsForListType(actor, type, action) {
    if (type === 'cost') {
      if (action !== 'read' && action !== 'cost') {
        fail('authz/invalid-request', 'cost supports read or cost actions only', 400, { field: 'action' });
      }
      return this.#accessibleSets(actor, 'cost');
    }
    return this.#accessibleSets(actor, action);
  }

  #accessibleRows(actor, type, action) {
    const sets = this.#setsForListType(actor, type, action);
    const config = LIST_CONFIG[type];
    const rows = this.db.prepare(`SELECT * FROM ${config.table} ORDER BY ${config.order}`).all();
    const key = type === 'cost' ? 'costEvents' : SET_KEY_BY_TYPE[type];
    return rows.filter((row) => sets[key].has(row.id));
  }

  // ----- authorize internals --------------------------------------------------------------

  #authorizeActor(actor, request) {
    if (!isRecord(request)) fail('authz/invalid-request', 'authorization request must be a plain object', 400);
    const type = typeof request.type === 'string' ? request.type.trim().toLowerCase() : '';
    if (!type) fail('authz/invalid-request', 'type is required', 400, { field: 'type' });
    const action = request.action === undefined ? 'read' : String(request.action).trim().toLowerCase();
    if (!ACTION_SET.has(action)) fail('authz/invalid-request', `action must be one of ${AUTHZ_ACTIONS.join(', ')}`, 400, { field: 'action' });

    if (type === 'search') {
      if (action !== 'read') fail('authz/invalid-request', 'search only supports the read action', 400, { field: 'action' });
      if (actor.kind === 'legacy-bootstrap' && action !== 'read') fail('authz/legacy-read-only', 'legacy migration context is read-only', 403);
      return { allowed: true, type: 'search', id: null, action: 'read' };
    }

    if (type === 'export') {
      if (action !== 'export' && action !== 'read') {
        fail('authz/invalid-request', 'export type supports the export action only', 400, { field: 'action' });
      }
      if (actor.kind === 'legacy-bootstrap') fail('authz/legacy-read-only', 'legacy migration context is read-only', 403);
      const scope = isRecord(request.scope) ? request.scope : null;
      if (!scope) fail('authz/scope-required', 'export requires a scope: {type, id} of the resource being exported', 400, { field: 'scope' });
      const scopeType = typeof scope.type === 'string' ? scope.type.trim().toLowerCase() : '';
      if (!scopeType || scopeType === 'export' || scopeType === 'search') {
        fail('authz/invalid-request', 'export scope must name a concrete resource', 400, { field: 'scope.type' });
      }
      const id = requireId(scope.id, 'scope.id');
      const decision = this.#authorizeActor(actor, { type: scopeType, id, action: 'export' });
      return { allowed: true, type: 'export', id, action: 'export', scopeType: decision.type };
    }

    if (type === 'cost') {
      if (action !== 'read' && action !== 'cost') {
        fail('authz/invalid-request', 'cost supports read or cost actions only', 400, { field: 'action' });
      }
      if (actor.kind === 'legacy-bootstrap' && action !== 'read') {
        fail('authz/legacy-read-only', 'legacy migration context is read-only', 403);
      }
      return this.#authorizeCost(actor, request);
    }

    if (!SEARCH_SET_KEY[type] && !SET_KEY_BY_TYPE[type]) {
      fail('authz/invalid-request', `unsupported resource type ${JSON.stringify(request.type)}`, 400, { field: 'type' });
    }
    if (actor.kind === 'legacy-bootstrap' && action !== 'read') {
      fail('authz/legacy-read-only', 'legacy migration context is read-only', 403);
    }
    const id = requireId(request.id);
    const key = SET_KEY_BY_TYPE[type];
    const sets = this.#accessibleSets(actor, action);
    if (sets[key].has(id)) {
      return { allowed: true, type, id, action };
    }
    return this.#throwDenied(actor, type, id, action);
  }

  #authorizeCost(actor, request) {
    if (request.id !== undefined && request.id !== null && request.id !== '') {
      const id = requireId(request.id, 'id');
      const sets = this.#accessibleSets(actor, 'cost');
      if (sets.costEvents.has(id)) return { allowed: true, type: 'cost', id, action: 'cost' };
      // A raw cost_records row has no ownership/parent columns: never authorized.
      const rawCost = this.db.prepare('SELECT id FROM cost_records WHERE id = ?').get(id);
      if (rawCost) {
        fail('authz/unscoped-resource', 'cost_records rows have no owning scope and cannot be authorized; use a scoped cost source', 403, { id });
      }
      return this.#throwDenied(actor, 'cost', id, 'cost');
    }
    const scope = isRecord(request.scope) ? request.scope : null;
    if (!scope) fail('authz/scope-required', 'cost requires either a cost event id or an explicit scope', 400, { field: 'scope' });
    const checks = [
      ['organizationId', 'organization'],
      ['workspaceId', 'workspace'],
      ['projectId', 'project'],
      ['gameId', 'game'],
      ['conversationId', 'conversation'],
    ];
    let any = false;
    for (const [field, scopeType] of checks) {
      if (scope[field] === undefined || scope[field] === null || scope[field] === '') continue;
      any = true;
      const id = requireId(scope[field], `scope.${field}`);
      if (scopeType === 'organization') {
        const sets = this.#accessibleSets(actor, 'cost');
        if (!sets.organizationIds.has(id)) {
          const info = this.#organizationInfo(id);
          if (!info) fail('authz/not-found', 'organization not found for this principal', 404, { organizationId: id });
          if (actor.organizationIds.includes(id)) fail('authz/forbidden', 'membership role does not permit the cost action', 403, { organizationId: id });
          fail('authz/not-found', 'organization not found for this principal', 404, { organizationId: id });
        }
      } else {
        this.#authorizeActor(actor, { type: scopeType, id, action: 'cost' });
      }
    }
    if (!any) fail('authz/scope-required', 'cost scope must name organizationId, workspaceId, projectId, gameId or conversationId', 400, { field: 'scope' });
    return { allowed: true, type: 'cost', id: null, action: 'cost' };
  }

  #organizationInfo(organizationId) {
    if (typeof organizationId !== 'string' || !organizationId) return null;
    const row = this.db.prepare('SELECT id, tenant_id FROM organizations WHERE id = ?').get(organizationId);
    return row ? { organizationId: row.id, tenantId: row.tenant_id } : null;
  }

  #throwDenied(actor, type, id, action) {
    const info = this.#resourceInfo(type, id);
    if (!info) fail('authz/not-found', `${type} not found for this principal`, 404, { type, id });
    if (info.inconsistent) {
      fail('authz/inconsistent-parent', 'resource parent links disagree; access refused', 409, { type, id });
    }
    if (info.unscoped) {
      fail('authz/unscoped-resource', 'resource has no owning scope; access refused', 403, { type, id });
    }
    if (info.archived) fail('authz/resource-archived', `${type} is archived or deleted`, 403, { type, id });
    if (info.revoked) fail('authz/resource-revoked', `${type} is revoked, deleted or otherwise inactive`, 403, { type, id });
    if (info.organizationId && actor.organizationIds.includes(info.organizationId)) {
      fail('authz/forbidden', `membership role does not permit ${action} on this ${type}`, 403, { type, id, action });
    }
    if (info.tenantScoped === true && info.tenantId === actor.tenantId) {
      fail('authz/forbidden', `membership role does not permit ${action} on this ${type}`, 403, { type, id, action });
    }
    fail('authz/not-found', `${type} not found for this principal`, 404, { type, id });
  }

  /**
   * Lightweight raw-state lookup used to classify a denial (404 vs 403) only. Never used to
   * grant access. Returns null when the row does not exist.
   */
  #resourceInfo(type, id) {
    const wsState = this.#workspaceState();
    const archivedWorkspace = (workspaceId, fallbackArchived = false) => !wsState.ok
      || wsState.archived.has(workspaceId) || fallbackArchived === true;
    const projectInfo = (projectId) => {
      const p = this.db.prepare(`SELECT p.id, p.workspace_id, p.status, w.org_id, o.tenant_id
        FROM projects p JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id WHERE p.id = ?`).get(projectId);
      if (!p) return null;
      return {
        organizationId: p.org_id,
        tenantId: p.tenant_id,
        archived: archivedWorkspace(p.workspace_id, ARCHIVED_STATUS.has(String(p.status ?? ''))),
      };
    };
    switch (type) {
      case 'workspace': {
        const r = this.db.prepare(`SELECT w.id, w.org_id, o.tenant_id FROM workspaces w
          LEFT JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(id);
        return r ? { organizationId: r.org_id, tenantId: r.tenant_id ?? null, archived: archivedWorkspace(r.id) } : null;
      }
      case 'project':
        return projectInfo(id);
      case 'conversation': {
        const c = this.db.prepare('SELECT id, project_id, archived, deleted_at FROM conversations WHERE id = ?').get(id);
        if (!c) return null;
        const info = projectInfo(c.project_id);
        if (!info) return null;
        return { ...info, archived: info.archived || Number(c.archived) === 1 || Boolean(c.deleted_at) };
      }
      case 'prompt':
      case 'queue': {
        const p = this.db.prepare(`SELECT pr.id, pr.project_id, pr.conversation_id, c.archived AS conv_archived,
            c.deleted_at AS conv_deleted FROM prompt_runs pr
          LEFT JOIN conversations c ON c.id = pr.conversation_id WHERE pr.id = ?`).get(id);
        if (!p) return null;
        const info = projectInfo(p.project_id);
        if (!info) return null;
        return { ...info, archived: info.archived || Number(p.conv_archived) === 1 || Boolean(p.conv_deleted) };
      }
      case 'game': {
        const g = this.db.prepare('SELECT id, project_id, status FROM game_projects WHERE id = ?').get(id);
        if (!g) return null;
        const info = projectInfo(g.project_id);
        if (!info) return null;
        return { ...info, archived: info.archived || ARCHIVED_STATUS.has(String(g.status ?? '')) };
      }
      case 'artifact': {
        const a = this.db.prepare('SELECT id, project_id, prompt_id FROM artifacts WHERE id = ?').get(id);
        if (!a) return null;
        let projectId = a.project_id;
        if (a.prompt_id != null) {
          const prompt = this.db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(a.prompt_id);
          if (!prompt) return { organizationId: null, tenantId: null, unscoped: true };
          if (projectId != null && projectId !== prompt.project_id) return { inconsistent: true };
          projectId = prompt.project_id;
        }
        if (projectId == null) return { organizationId: null, tenantId: null, unscoped: true };
        const info = projectInfo(projectId);
        return info ?? { organizationId: null, tenantId: null, unscoped: true };
      }
      case 'approval': {
        const a = this.db.prepare('SELECT id, scope, scope_id FROM approvals WHERE id = ?').get(id);
        if (!a) return null;
        let target = approvalTarget(a);
        if (!target && APPROVAL_STEP_SCOPES.has(String(a.scope ?? '').trim().toLowerCase())) {
          target = approvalStepTarget(a, criterionGoalIndex(this.db));
        }
        if (!target) return { organizationId: null, tenantId: null, unresolved: true };
        if (target.kind === 'tenant') return { organizationId: null, tenantId: target.tenantId, tenantScoped: true };
        if (target.type === 'organization') {
          const org = this.#organizationInfo(target.id);
          return org ? { organizationId: org.organizationId, tenantId: org.tenantId } : { organizationId: null, tenantId: null, unresolved: true };
        }
        const info = this.#resourceInfo(target.type, target.id);
        return info ?? { organizationId: null, tenantId: null, unresolved: true };
      }
      case 'device': {
        const d = this.db.prepare('SELECT id, user_id, state, revoked_at FROM devices WHERE id = ?').get(id);
        if (!d) return null;
        return { organizationId: null, tenantId: null, ownerUserId: d.user_id, revoked: Boolean(d.revoked_at) || String(d.state ?? '') === 'revoked' };
      }
      case 'memory': {
        const m = this.db.prepare('SELECT id, project_id, scope, scope_ref, status, expires_at, created_by FROM memory_entries WHERE id = ?').get(id);
        if (!m) return null;
        const revoked = MEMORY_REVOKED_STATUS.has(String(m.status ?? ''))
          || Boolean(m.expires_at && Number.isFinite(Date.parse(m.expires_at)) && Date.parse(m.expires_at) <= this.#nowMs());
        let info = { organizationId: null, tenantId: null, archived: false };
        if (m.project_id != null) {
          info = projectInfo(m.project_id) ?? { organizationId: null, tenantId: null, unscoped: true };
        } else if (m.scope === 'workspace') {
          const w = this.db.prepare(`SELECT w.id, w.org_id, o.tenant_id FROM workspaces w LEFT JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(m.scope_ref);
          if (w) info = { organizationId: w.org_id, tenantId: w.tenant_id ?? null, archived: archivedWorkspace(w.id) };
        } else if (m.scope === 'organization') {
          const org = this.#organizationInfo(m.scope_ref);
          if (org) info = { organizationId: org.organizationId, tenantId: org.tenantId, archived: false };
        } else if (m.scope === 'conversation') {
          info = this.#resourceInfo('conversation', m.scope_ref) ?? info;
        } else if (m.scope === 'project') {
          info = this.#resourceInfo('project', m.scope_ref) ?? info;
        } else if (m.scope === 'repository') {
          const repo = this.db.prepare('SELECT project_id FROM repositories WHERE id = ?').get(m.scope_ref);
          if (repo) info = this.#resourceInfo('project', repo.project_id) ?? info;
        }
        return { ...info, revoked };
      }
      case 'work_item': {
        const wi = this.db.prepare('SELECT id, project_id, deleted_at FROM work_items WHERE id = ?').get(id);
        if (!wi) return null;
        const info = projectInfo(wi.project_id);
        if (!info) return null;
        return { ...info, archived: info.archived || Boolean(wi.deleted_at) };
      }
      case 'goal': {
        const g = this.db.prepare('SELECT id, workspace_id, project_id, state, archived_at, deleted_at FROM goals WHERE id = ?').get(id);
        if (!g) return null;
        const info = g.project_id != null ? projectInfo(g.project_id) : (() => {
          const w = this.db.prepare(`SELECT w.id, w.org_id, o.tenant_id FROM workspaces w LEFT JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(g.workspace_id);
          return w ? { organizationId: w.org_id, tenantId: w.tenant_id ?? null, archived: archivedWorkspace(w.id) } : null;
        })();
        if (!info) return null;
        const archived = info.archived || Boolean(g.archived_at) || Boolean(g.deleted_at) || ARCHIVED_STATUS.has(String(g.state ?? ''));
        return { ...info, archived };
      }
      case 'cost': {
        const event = this.db.prepare('SELECT id, game_id FROM game_cost_events WHERE id = ?').get(id);
        if (!event) return null;
        const game = this.db.prepare('SELECT id, project_id, status FROM game_projects WHERE id = ?').get(event.game_id);
        if (!game) return { organizationId: null, tenantId: null, unscoped: true };
        const info = projectInfo(game.project_id);
        if (!info) return { organizationId: null, tenantId: null, unscoped: true };
        return { ...info, archived: info.archived || ARCHIVED_STATUS.has(String(game.status ?? '')) };
      }
      default:
        return null;
    }
  }
}

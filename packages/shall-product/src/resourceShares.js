// V6.4 §5 — explicit, DB-backed per-resource account shares.
//
// This is the storage + management layer behind PrincipalAuthorizationService's injected
// `shareProvider({ accountId, userId, now })`. A share grants ONE exact account (a
// shall_accounts id, never a public link / token / email / role / wildcard) access to ONE
// shareable resource with an explicit action list, optionally until `expiresAt`.
//
// Security properties:
//  * The grantee is bound by account id and tenant. Creation validates that the actor and
//    target account are active, belong to the same tenant as the resource, and that the
//    resource exists and is currently active (not archived/deleted/revoked). There is no
//    "public" or "anyone with the link" share.
//  * Actions and resource types are strictly validated against the same AUTHZ enums the
//    authorization core uses; a share never grants an empty/unknown action list and never
//    adds organization membership or any action that is not listed.
//  * Creating/listing/revoking is authorized against the resource. By default that is the
//    owner check mirroring PrincipalAuthorizationService's role matrix: an active org_owner
//    membership in the resource's own organization/tenant, plus the recorded user owner for
//    user-owned resources (device.user_id, personal-memory created_by). An optional
//    `authorizeShare` hook replaces that check (e.g. wire it to
//    PrincipalAuthorizationService.authorize(context, {type, id, action:'share'})). Tenant
//    coherence is always enforced before the hook is consulted.
//  * The table is append-only-ish: rows can never be deleted and only `revoked_at` may be
//    set once (triggers reject everything else). Revocation is permanent. Audit rows are
//    append-only and every create/revoke also mirrors an event into `audit_events`.
//  * `shareProvider` re-reads the table on every call and filters `revoked_at IS NULL` and
//    `expires_at > now`, so revocation and expiry apply immediately (no cache). It fails
//    closed (returns []) for a bad clock, inactive/mismatched account-user pair, or any
//    corrupt row.
import { randomBytes } from 'node:crypto';
import { AUTHZ_ACTIONS, AUTHZ_SHAREABLE_RESOURCE_TYPES } from './principalAuthorization.js';
import { WORKSPACE_LIFECYCLE_STATE_KEY } from './workspaceLifecycle.js';

export class ResourceShareError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'ResourceShareError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => {
  throw new ResourceShareError(code, message, status, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Shareable resource types (same enum as AUTHZ_SHAREABLE_RESOURCE_TYPES). */
export const RESOURCE_SHARE_RESOURCE_TYPES = AUTHZ_SHAREABLE_RESOURCE_TYPES;
/** Actions a share may list (same enum as AUTHZ_ACTIONS). */
export const RESOURCE_SHARE_ACTIONS = AUTHZ_ACTIONS;
export const RESOURCE_SHARE_TABLES = Object.freeze(['shall_resource_shares', 'shall_resource_share_audit']);
export const RESOURCE_SHARE_AUDIT_ACTIONS = Object.freeze({
  created: 'resource_share.created',
  revoked: 'resource_share.revoked',
});
export const RESOURCE_SHARE_DEFAULT_AUDIT_LIMIT = 100;
export const RESOURCE_SHARE_MAX_AUDIT_LIMIT = 500;

const RESOURCE_TYPE_SET = new Set(AUTHZ_SHAREABLE_RESOURCE_TYPES);
const ACTION_SET = new Set(AUTHZ_ACTIONS);
const ARCHIVED_STATUS = new Set(['archived', 'deleted', 'revoked']);
const MEMORY_REVOKED_STATUS = new Set(['deleted', 'rejected', 'expired']);

function requireText(value, field, { max = 500 } = {}) {
  if (typeof value !== 'string') fail('shares/invalid-input', `${field} must be a non-empty string`, 400, { field });
  const text = value.trim();
  if (!text || text.length > max) fail('shares/invalid-input', `${field} must be 1-${max} characters`, 400, { field });
  if (/[\u0000-\u001f\u007f]/.test(text)) fail('shares/invalid-input', `${field} must not contain control characters`, 400, { field });
  return text;
}

function normalizeResourceType(value) {
  const type = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!RESOURCE_TYPE_SET.has(type)) {
    fail('shares/invalid-resource-type', `resourceType must be one of ${AUTHZ_SHAREABLE_RESOURCE_TYPES.join(', ')}`, 400, { field: 'resourceType' });
  }
  return type;
}

/** Strict action list: non-empty, unique, each an AUTHZ action; stored in canonical order. */
function normalizeActions(value) {
  if (!Array.isArray(value) || value.length === 0) {
    fail('shares/invalid-actions', `actions must be a non-empty array of allowed actions (${AUTHZ_ACTIONS.join(', ')})`, 400, { field: 'actions' });
  }
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') fail('shares/invalid-actions', 'each action must be a string', 400, { field: 'actions' });
    const action = raw.trim().toLowerCase();
    if (!ACTION_SET.has(action)) {
      fail('shares/invalid-actions', `unknown action ${JSON.stringify(raw)}`, 400, { field: 'actions', action: raw });
    }
    if (seen.has(action)) fail('shares/invalid-actions', `duplicate action ${JSON.stringify(action)}`, 400, { field: 'actions', action });
    seen.add(action);
  }
  // Deterministic storage order follows the AUTHZ_ACTIONS declaration order.
  return AUTHZ_ACTIONS.filter((action) => seen.has(action));
}

function parseActions(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > AUTHZ_ACTIONS.length) return null;
  const seen = new Set();
  for (const action of parsed) {
    if (typeof action !== 'string' || !ACTION_SET.has(action) || seen.has(action)) return null;
    seen.add(action);
  }
  return parsed.slice();
}

function normalizeExpiresAt(value, nowMs) {
  if (value === undefined || value === null || value === '') return null;
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  else ms = NaN;
  if (!Number.isFinite(ms)) fail('shares/invalid-expiry', 'expiresAt must be a valid ISO date, Date or epoch milliseconds', 400, { field: 'expiresAt' });
  if (ms <= nowMs) fail('shares/invalid-expiry', 'expiresAt must be in the future', 400, { field: 'expiresAt' });
  return new Date(ms).toISOString();
}

function booleanOption(value, field) {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') fail('shares/invalid-input', `${field} must be a boolean`, 400, { field });
  return value;
}

function auditLimit(value) {
  if (value === undefined) return RESOURCE_SHARE_DEFAULT_AUDIT_LIMIT;
  if (!Number.isInteger(value) || value < 1 || value > RESOURCE_SHARE_MAX_AUDIT_LIMIT) {
    fail('shares/invalid-input', `limit must be an integer between 1 and ${RESOURCE_SHARE_MAX_AUDIT_LIMIT}`, 400, { field: 'limit' });
  }
  return value;
}

function shareIsActive(row, nowMs) {
  if (!row || row.revoked_at) return false;
  if (row.expires_at) {
    const ms = Date.parse(row.expires_at);
    if (!Number.isFinite(ms) || nowMs >= ms) return false;
  }
  return parseActions(row.actions_json) !== null;
}

/**
 * DB-backed per-resource shares. One instance per store handle.
 *
 * `new ResourceShareService(db, { now?, authorizeShare? })`
 *  - `now`: injectable clock `() => Date | epochMs | ISO string` (default `() => new Date()`).
 *  - `authorizeShare`: optional trusted hook `(request) => boolean | { allowed: boolean }`.
 *    Any other return value or a throw is a denial (fail closed). When omitted, the
 *    built-in owner check applies (see #authorize). The request carries
 *    `{ actorAccountId, actorUserId, actorTenantId, operation, resourceType, resourceId,
 *    targetAccountId, shareId, resource }`; a `create` request additionally carries the
 *    canonical `actions` array so the hook can reject grants beyond the actor's own
 *    permissions on that resource.
 *
 * `shares.shareProvider` is bound and can be passed directly as the
 * `PrincipalAuthorizationService` `shareProvider` option.
 */
export class ResourceShareService {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('shares/invalid-store', 'ResourceShareService requires a SQLite store handle', 500);
    }
    const opts = isRecord(options) ? options : {};
    if (opts.now !== undefined && typeof opts.now !== 'function') fail('shares/invalid-clock', 'now must be a function', 500);
    if (opts.authorizeShare !== undefined && opts.authorizeShare !== null && typeof opts.authorizeShare !== 'function') {
      fail('shares/invalid-authorizer', 'authorizeShare must be a function', 500);
    }
    this.db = db;
    this._clock = typeof opts.now === 'function' ? opts.now : () => new Date();
    this.authorizeShare = typeof opts.authorizeShare === 'function' ? opts.authorizeShare : null;
    const migrated = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'shall_resource_shares'").get();
    if (!migrated) fail('shares/migration-required', 'migration 0064_v64_resource_shares must be applied first', 500);
    this.shareProvider = this.shareProvider.bind(this);
  }

  // ----- clock / ids / transactions ----------------------------------------------------

  #clockMs() {
    const value = this._clock();
    let ms;
    if (value instanceof Date) ms = value.getTime();
    else if (typeof value === 'number') ms = value;
    else if (typeof value === 'string') ms = Date.parse(value);
    else ms = NaN;
    if (!Number.isFinite(ms)) fail('shares/invalid-clock', 'now must return a valid Date, epoch ms or ISO string', 500);
    return ms;
  }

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

  // ----- views / row helpers ------------------------------------------------------------

  #view(row, nowMs) {
    const actions = parseActions(row.actions_json);
    const revoked = Boolean(row.revoked_at);
    const expired = row.expires_at ? (() => { const ms = Date.parse(row.expires_at); return !Number.isFinite(ms) || nowMs >= ms; })() : false;
    return {
      id: row.id,
      accountId: row.account_id,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      actions: actions ?? [],
      expiresAt: row.expires_at ?? null,
      revokedAt: row.revoked_at ?? null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      tenantId: row.tenant_id,
      active: !revoked && !expired && actions !== null,
    };
  }

  #loadAccount(accountId) {
    return this.db.prepare(`SELECT a.id, a.user_id, a.status AS account_status, u.tenant_id, u.status AS user_status
      FROM shall_accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(accountId) ?? null;
  }

  #requireActiveActor(accountId) {
    const id = requireText(accountId, 'actorAccountId', { max: 200 });
    const row = this.#loadAccount(id);
    if (!row || row.account_status !== 'active' || row.user_status !== 'active') {
      fail('shares/actor-not-active', 'actor account is missing or not active', 403, { actorAccountId: id });
    }
    return { id: row.id, userId: row.user_id, tenantId: row.tenant_id };
  }

  // ----- resource resolution (mirrors PrincipalAuthorizationService parent chains) ------

  #workspaceState() {
    let row;
    try {
      row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_LIFECYCLE_STATE_KEY);
    } catch {
      return { corrupt: true, archived: new Set() };
    }
    if (!row) return { corrupt: false, archived: new Set() };
    let parsed;
    try { parsed = JSON.parse(row.value_json); } catch { return { corrupt: true, archived: new Set() }; }
    if (!isRecord(parsed)) return { corrupt: true, archived: new Set() };
    const archived = parsed.archived;
    if (archived === undefined || archived === null) return { corrupt: false, archived: new Set() };
    if (!isRecord(archived)) return { corrupt: true, archived: new Set() };
    return { corrupt: false, archived: new Set(Object.keys(archived)) };
  }

  #notFound() {
    return { found: false, active: false, tenantId: null, organizationId: null, projectId: null, directOwnerUserId: null, reason: 'not-found' };
  }

  #unresolved() {
    return { found: true, active: false, tenantId: null, organizationId: null, projectId: null, directOwnerUserId: null, reason: 'unresolved' };
  }

  #finish(info) {
    const active = info.active === true;
    return {
      found: true,
      active,
      tenantId: info.tenantId ?? null,
      organizationId: info.organizationId ?? null,
      projectId: info.projectId ?? null,
      directOwnerUserId: info.directOwnerUserId ?? null,
      reason: active ? null : (info.reason ?? 'inactive'),
    };
  }

  /** Resolve a shareable resource to its tenant/organization/parent/owner + active state. */
  #resolveResource(resourceType, resourceId, nowMs) {
    const db = this.db;
    const wsState = this.#workspaceState();

    const workspaceInfo = (id) => {
      const w = db.prepare(`SELECT w.id, w.org_id, o.tenant_id FROM workspaces w
        JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(id);
      if (!w) return null;
      const archived = wsState.corrupt || wsState.archived.has(w.id);
      return { tenantId: w.tenant_id, organizationId: w.org_id, projectId: null, active: !archived, reason: archived ? 'archived' : null };
    };
    const projectInfo = (id) => {
      const p = db.prepare(`SELECT p.id, p.workspace_id, p.status, w.org_id, o.tenant_id
        FROM projects p JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id WHERE p.id = ?`).get(id);
      if (!p) return null;
      const archived = wsState.corrupt || wsState.archived.has(p.workspace_id) || ARCHIVED_STATUS.has(String(p.status ?? ''));
      return { tenantId: p.tenant_id, organizationId: p.org_id, projectId: p.id, active: !archived, reason: archived ? 'archived' : null };
    };
    const promptInfo = (prompt) => {
      const project = projectInfo(prompt.project_id);
      if (!project) return null;
      let active = project.active;
      if (prompt.conversation_id) {
        const conv = db.prepare('SELECT id, archived, deleted_at FROM conversations WHERE id = ?').get(prompt.conversation_id);
        if (!conv || Number(conv.archived) === 1 || conv.deleted_at) active = false;
      }
      return { ...project, active, reason: active ? null : (project.reason ?? 'archived') };
    };

    switch (resourceType) {
      case 'workspace': {
        const info = workspaceInfo(resourceId);
        return info ? this.#finish(info) : this.#notFound();
      }
      case 'project': {
        const info = projectInfo(resourceId);
        return info ? this.#finish(info) : this.#notFound();
      }
      case 'conversation': {
        const c = db.prepare('SELECT id, project_id, archived, deleted_at FROM conversations WHERE id = ?').get(resourceId);
        if (!c) return this.#notFound();
        const project = projectInfo(c.project_id);
        if (!project) return this.#unresolved();
        const inactive = !project.active || Number(c.archived) === 1 || Boolean(c.deleted_at);
        return this.#finish({ ...project, active: !inactive, reason: inactive ? (project.reason ?? 'archived') : null });
      }
      case 'prompt':
      case 'queue': {
        const prompt = db.prepare('SELECT id, project_id, conversation_id FROM prompt_runs WHERE id = ?').get(resourceId);
        if (!prompt) return this.#notFound();
        const info = promptInfo(prompt);
        return info ? this.#finish(info) : this.#unresolved();
      }
      case 'game': {
        const g = db.prepare('SELECT id, project_id, status FROM game_projects WHERE id = ?').get(resourceId);
        if (!g) return this.#notFound();
        const project = projectInfo(g.project_id);
        if (!project) return this.#unresolved();
        const inactive = !project.active || ARCHIVED_STATUS.has(String(g.status ?? ''));
        return this.#finish({ ...project, active: !inactive, reason: inactive ? (project.reason ?? 'archived') : null });
      }
      case 'artifact': {
        const a = db.prepare('SELECT id, project_id, prompt_id FROM artifacts WHERE id = ?').get(resourceId);
        if (!a) return this.#notFound();
        const prompt = a.prompt_id != null
          ? db.prepare('SELECT id, project_id, conversation_id FROM prompt_runs WHERE id = ?').get(a.prompt_id)
          : null;
        if (a.project_id != null) {
          const project = projectInfo(a.project_id);
          if (!project) return this.#unresolved();
          if (a.prompt_id != null) {
            if (!prompt || prompt.project_id !== a.project_id) {
              return this.#finish({ ...project, active: false, reason: 'inconsistent-parent' });
            }
            const pi = promptInfo(prompt);
            if (!pi) return this.#unresolved();
            if (!pi.active) return this.#finish({ ...project, active: false, reason: pi.reason ?? 'archived' });
          }
          return this.#finish(project);
        }
        if (a.prompt_id != null) {
          if (!prompt) return this.#unresolved();
          const pi = promptInfo(prompt);
          return pi ? this.#finish(pi) : this.#unresolved();
        }
        return this.#finish({ tenantId: null, organizationId: null, projectId: null, active: false, reason: 'unscoped-resource' });
      }
      case 'memory': {
        const m = db.prepare(`SELECT id, project_id, scope, scope_ref, status, expires_at, created_by
          FROM memory_entries WHERE id = ?`).get(resourceId);
        if (!m) return this.#notFound();
        let revokedByStatus = MEMORY_REVOKED_STATUS.has(String(m.status ?? ''));
        if (!revokedByStatus && m.expires_at) {
          const expiresMs = Date.parse(m.expires_at);
          if (Number.isFinite(expiresMs) && expiresMs <= nowMs) revokedByStatus = true;
        }
        let base = null;
        let directOwnerUserId = null;
        if (m.project_id != null) {
          base = projectInfo(m.project_id);
        } else {
          switch (m.scope) {
            case 'workspace': base = workspaceInfo(m.scope_ref); break;
            case 'organization': {
              const org = db.prepare('SELECT id, tenant_id FROM organizations WHERE id = ?').get(m.scope_ref);
              if (org) base = { tenantId: org.tenant_id, organizationId: org.id, projectId: null, active: true, reason: null };
              break;
            }
            case 'conversation': {
              const c = db.prepare('SELECT id, project_id, archived, deleted_at FROM conversations WHERE id = ?').get(m.scope_ref);
              if (c) {
                const project = projectInfo(c.project_id);
                if (project) {
                  const inactive = !project.active || Number(c.archived) === 1 || Boolean(c.deleted_at);
                  base = { ...project, active: !inactive, reason: inactive ? (project.reason ?? 'archived') : null };
                }
              }
              break;
            }
            case 'project': base = projectInfo(m.scope_ref); break;
            case 'repository': {
              const repo = db.prepare('SELECT project_id FROM repositories WHERE id = ?').get(m.scope_ref);
              if (repo) base = projectInfo(repo.project_id);
              break;
            }
            default: {
              // Personal/global/temporary/agent/role scopes are creator-owned, exactly as in
              // PrincipalAuthorizationService: the creator's user id is the only owner.
              const user = db.prepare('SELECT id, tenant_id FROM users WHERE id = ?').get(m.created_by);
              if (user) {
                base = { tenantId: user.tenant_id, organizationId: null, projectId: null, active: true, reason: null };
                directOwnerUserId = user.id;
              }
            }
          }
        }
        if (!base) return this.#unresolved();
        const active = base.active === true && !revokedByStatus;
        return this.#finish({
          ...base,
          active,
          reason: active ? null : (revokedByStatus ? 'revoked' : (base.reason ?? 'archived')),
          directOwnerUserId,
        });
      }
      case 'device': {
        const d = db.prepare('SELECT id, user_id, state, revoked_at FROM devices WHERE id = ?').get(resourceId);
        if (!d) return this.#notFound();
        const user = db.prepare('SELECT id, tenant_id FROM users WHERE id = ?').get(d.user_id);
        if (!user) return this.#unresolved();
        const revoked = Boolean(d.revoked_at) || String(d.state ?? '') === 'revoked';
        return this.#finish({
          tenantId: user.tenant_id,
          organizationId: null,
          projectId: null,
          active: !revoked,
          reason: revoked ? 'revoked' : null,
          directOwnerUserId: d.user_id,
        });
      }
      default:
        return this.#notFound();
    }
  }

  // ----- authorization ------------------------------------------------------------------

  #hasOrgOwnerRole(actor, organizationId) {
    const row = this.db.prepare(`SELECT 1 AS ok FROM shall_account_memberships m
      JOIN shall_account_membership_roles r ON r.membership_id = m.id AND r.role = 'org_owner'
      JOIN organizations o ON o.id = m.organization_id AND o.tenant_id = ?
      JOIN shall_accounts a ON a.id = m.account_id AND a.status = 'active'
      WHERE m.account_id = ? AND m.organization_id = ? AND m.status = 'active' LIMIT 1`).get(actor.tenantId, actor.id, organizationId);
    return Boolean(row);
  }

  /**
   * Authorize one share-management operation for an actor.
   *  - With `authorizeShare`, the hook is authoritative (throw/false/other → 403).
   *  - Without it, an active org_owner membership in the resource's own organization (same
   *    tenant) may manage shares; user-owned devices and creator-owned personal memories
   *    may only be shared by their recorded user. A share's creator may always revoke it.
   */
  #authorize(actor, request) {
    if (this.authorizeShare) {
      let result;
      try {
        result = this.authorizeShare({
          actorAccountId: actor.id,
          actorUserId: actor.userId,
          actorTenantId: actor.tenantId,
          operation: request.operation,
          resourceType: request.resourceType,
          resourceId: request.resourceId,
          targetAccountId: request.targetAccountId ?? null,
          shareId: request.shareId ?? null,
          // Only a create carries a requested action list; list/revoke omit it.
          ...(request.operation === 'create' ? { actions: Array.isArray(request.actions) ? [...request.actions] : [] } : {}),
          resource: request.resource && request.resource.found !== false
            ? {
                tenantId: request.resource.tenantId ?? null,
                organizationId: request.resource.organizationId ?? null,
                projectId: request.resource.projectId ?? null,
                active: request.resource.active === true,
              }
            : null,
        });
      } catch {
        fail('shares/forbidden', 'share authorization hook denied the request', 403, { operation: request.operation });
      }
      const allowed = result === true || (isRecord(result) && result.allowed === true);
      if (!allowed) {
        fail('shares/forbidden', 'share authorization hook denied the request', 403, { operation: request.operation });
      }
      return;
    }

    // Creator can always revoke their own share (an access-reducing operation).
    if (request.operation === 'revoke' && request.share && request.share.created_by === actor.id) return;

    const resource = request.resource;
    if (!resource || resource.found === false) {
      fail('shares/forbidden', 'not allowed to manage shares for this resource', 403, { resourceType: request.resourceType, resourceId: request.resourceId });
    }
    if (resource.directOwnerUserId) {
      if (resource.directOwnerUserId === actor.userId) return;
      fail('shares/forbidden', 'only the recorded resource owner may manage this resource\'s shares', 403, { resourceType: request.resourceType, resourceId: request.resourceId });
    }
    if (resource.organizationId && this.#hasOrgOwnerRole(actor, resource.organizationId)) return;
    fail('shares/forbidden', 'only an active organization owner may manage this resource\'s shares', 403, {
      resourceType: request.resourceType, resourceId: request.resourceId,
    });
  }

  // ----- CRUD ---------------------------------------------------------------------------

  /**
   * Create an explicit share for one exact active account in the resource's tenant.
   * Input: { actorAccountId, accountId, resourceType, resourceId, actions, expiresAt? }
   * (accountId is the grantee; actorAccountId is the manager/creator).
   * Throws `shares/already-exists` (409) when an unrevoked, unexpired share already exists
   * for the same grantee+resource (revoke it first). An expired unrevoked row is closed
   * (revoked_at set, audited) and replaced within the same transaction.
   */
  createShare(input = {}) {
    if (!isRecord(input)) fail('shares/invalid-input', 'createShare requires an options object', 400);
    const actor = this.#requireActiveActor(input.actorAccountId);
    const resourceType = normalizeResourceType(input.resourceType);
    const resourceId = requireText(input.resourceId, 'resourceId', { max: 500 });
    const targetAccountId = requireText(input.accountId, 'accountId', { max: 200 });
    const actions = normalizeActions(input.actions);
    const nowMs = this.#clockMs();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = normalizeExpiresAt(input.expiresAt, nowMs);

    const resource = this.#resolveResource(resourceType, resourceId, nowMs);
    if (!resource.found) fail('shares/resource-not-found', 'resource not found', 404, { resourceType, resourceId });
    // Cross-tenant ids are indistinguishable from missing ids (checked before activity state).
    if (resource.tenantId && resource.tenantId !== actor.tenantId) {
      fail('shares/resource-not-found', 'resource not found', 404, { resourceType, resourceId });
    }
    if (!resource.tenantId || resource.active !== true) {
      fail('shares/resource-inactive', `resource is not active/shareable (${resource.reason})`, 409, { resourceType, resourceId, reason: resource.reason });
    }

    // `actions` is passed to the hook as well so a delegating authorizer can
    // refuse a grant that exceeds the actor's own permissions on the resource.
    this.#authorize(actor, { operation: 'create', resourceType, resourceId, targetAccountId, resource, actions });

    const target = this.#loadAccount(targetAccountId);
    if (!target) fail('shares/target-not-found', 'target account not found', 404, { accountId: targetAccountId });
    if (target.id === actor.id) fail('shares/self-share', 'cannot create a share for the creating account', 400, { accountId: targetAccountId });
    if (target.account_status !== 'active' || target.user_status !== 'active') {
      fail('shares/target-inactive', 'target account is not active', 403, { accountId: targetAccountId });
    }
    if (target.tenant_id !== resource.tenantId) {
      fail('shares/cross-tenant', 'target account belongs to a different tenant than the resource', 403, { accountId: targetAccountId });
    }

    return this.#transaction(() => {
      const existing = this.db.prepare(`SELECT * FROM shall_resource_shares
        WHERE account_id = ? AND resource_type = ? AND resource_id = ? AND revoked_at IS NULL`).get(targetAccountId, resourceType, resourceId);
      if (existing && shareIsActive(existing, nowMs)) {
        fail('shares/already-exists', 'an active share already exists for this account and resource; revoke it first', 409, { shareId: existing.id });
      }
      if (existing) this.#revokeRow(existing, actor.id, nowIso, { reason: 'expired_superseded' });

      const id = this.#newId('share');
      try {
        this.db.prepare(`INSERT INTO shall_resource_shares
          (id, tenant_id, account_id, resource_type, resource_id, actions_json, expires_at, revoked_at, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
          .run(id, resource.tenantId, targetAccountId, resourceType, resourceId, JSON.stringify(actions), expiresAt, actor.id, nowIso);
      } catch (error) {
        if (/UNIQUE constraint failed: shall_resource_shares/.test(String(error?.message ?? ''))) {
          fail('shares/already-exists', 'an active share already exists for this account and resource; revoke it first', 409);
        }
        throw error;
      }
      const inserted = this.db.prepare('SELECT * FROM shall_resource_shares WHERE id = ?').get(id);
      this.#audit('share_created', inserted, actor.id, nowIso, { actions, expiresAt });
      return this.#view(inserted, nowMs);
    });
  }

  /**
   * List shares on one resource (owner/manager view). Active only by default.
   * Input: { actorAccountId, resourceType, resourceId, includeInactive? }
   */
  listShares(input = {}) {
    if (!isRecord(input)) fail('shares/invalid-input', 'listShares requires an options object', 400);
    const actor = this.#requireActiveActor(input.actorAccountId);
    const resourceType = normalizeResourceType(input.resourceType);
    const resourceId = requireText(input.resourceId, 'resourceId', { max: 500 });
    const includeInactive = booleanOption(input.includeInactive, 'includeInactive');
    const nowMs = this.#clockMs();
    const resource = this.#resolveResource(resourceType, resourceId, nowMs);
    if (!resource.found || !resource.tenantId || resource.tenantId !== actor.tenantId) {
      fail('shares/resource-not-found', 'resource not found', 404, { resourceType, resourceId });
    }
    this.#authorize(actor, { operation: 'list', resourceType, resourceId, resource });
    const rows = includeInactive
      ? this.db.prepare(`SELECT * FROM shall_resource_shares
          WHERE tenant_id = ? AND resource_type = ? AND resource_id = ?
          ORDER BY created_at DESC, rowid DESC`).all(actor.tenantId, resourceType, resourceId)
      : this.db.prepare(`SELECT * FROM shall_resource_shares
          WHERE tenant_id = ? AND resource_type = ? AND resource_id = ?
            AND revoked_at IS NULL AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
          ORDER BY created_at DESC, rowid DESC`).all(actor.tenantId, resourceType, resourceId, new Date(nowMs).toISOString());
    return rows.map((row) => this.#view(row, nowMs));
  }

  /**
   * List shares held by one account (the recipient view used by tests/UI). Active only by
   * default. The caller MUST derive `accountId` from the verified session principal.
   * Input: { accountId, includeInactive? }
   */
  listSharesForAccount(input = {}) {
    if (!isRecord(input)) fail('shares/invalid-input', 'listSharesForAccount requires an options object', 400);
    const accountId = requireText(input.accountId, 'accountId', { max: 200 });
    const includeInactive = booleanOption(input.includeInactive, 'includeInactive');
    const account = this.#loadAccount(accountId);
    if (!account) fail('shares/target-not-found', 'account not found', 404, { accountId });
    const nowMs = this.#clockMs();
    const rows = includeInactive
      ? this.db.prepare('SELECT * FROM shall_resource_shares WHERE account_id = ? ORDER BY created_at DESC, rowid DESC').all(accountId)
      : this.db.prepare(`SELECT * FROM shall_resource_shares
          WHERE account_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
          ORDER BY created_at DESC, rowid DESC`).all(accountId, new Date(nowMs).toISOString());
    return rows.map((row) => this.#view(row, nowMs));
  }

  /**
   * Revoke one share (one-way, permanent). Idempotent for an already-revoked share.
   * Input: { actorAccountId, shareId, reason? }
   */
  revokeShare(input = {}) {
    if (!isRecord(input)) fail('shares/invalid-input', 'revokeShare requires an options object', 400);
    const actor = this.#requireActiveActor(input.actorAccountId);
    const shareId = requireText(input.shareId, 'shareId', { max: 200 });
    const reason = input.reason === undefined || input.reason === null || input.reason === ''
      ? null
      : requireText(input.reason, 'reason', { max: 500 });
    const row = this.db.prepare('SELECT * FROM shall_resource_shares WHERE id = ?').get(shareId);
    // Cross-tenant share ids are indistinguishable from missing ids.
    if (!row || row.tenant_id !== actor.tenantId) fail('shares/not-found', 'share not found', 404, { shareId });
    const nowMs = this.#clockMs();
    const nowIso = new Date(nowMs).toISOString();
    const resource = this.#resolveResource(row.resource_type, row.resource_id, nowMs);
    this.#authorize(actor, {
      operation: 'revoke',
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      shareId,
      share: row,
      resource: resource.found ? resource : null,
    });
    if (row.revoked_at) return this.#view(row, nowMs);

    return this.#transaction(() => {
      const result = this.db.prepare('UPDATE shall_resource_shares SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
        .run(nowIso, shareId);
      if (Number(result.changes) !== 1) {
        const fresh = this.db.prepare('SELECT * FROM shall_resource_shares WHERE id = ?').get(shareId);
        if (fresh && fresh.revoked_at) return this.#view(fresh, nowMs);
        fail('shares/integrity', 'share revocation did not update the row', 500, { shareId });
      }
      this.#audit('share_revoked', { ...row, revoked_at: nowIso }, actor.id, nowIso, reason ? { reason } : {});
      const updated = this.db.prepare('SELECT * FROM shall_resource_shares WHERE id = ?').get(shareId);
      return this.#view(updated, nowMs);
    });
  }

  /**
   * Read the append-only audit trail for one share (oldest first).
   * Input: { actorAccountId, shareId, limit? }
   */
  listAudit(input = {}) {
    if (!isRecord(input)) fail('shares/invalid-input', 'listAudit requires an options object', 400);
    const actor = this.#requireActiveActor(input.actorAccountId);
    const shareId = requireText(input.shareId, 'shareId', { max: 200 });
    const limit = auditLimit(input.limit);
    const share = this.db.prepare('SELECT * FROM shall_resource_shares WHERE id = ?').get(shareId);
    if (!share || share.tenant_id !== actor.tenantId) fail('shares/not-found', 'share not found', 404, { shareId });
    const nowMs = this.#clockMs();
    const resource = this.#resolveResource(share.resource_type, share.resource_id, nowMs);
    this.#authorize(actor, {
      operation: 'list', resourceType: share.resource_type, resourceId: share.resource_id,
      shareId, share, resource: resource.found ? resource : null,
    });
    const rows = this.db.prepare(`SELECT * FROM shall_resource_share_audit WHERE share_id = ?
      ORDER BY at ASC, rowid ASC LIMIT ?`).all(shareId, limit);
    return rows.map((row) => {
      let detail = {};
      try { detail = JSON.parse(row.detail_json) ?? {}; } catch { detail = {}; }
      return {
        id: row.id,
        at: row.at,
        event: row.event,
        shareId: row.share_id,
        tenantId: row.tenant_id,
        accountId: row.account_id,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        actorAccountId: row.actor_account_id,
        detail,
      };
    });
  }

  // ----- audit --------------------------------------------------------------------------

  #audit(event, shareRow, actorAccountId, at, detail = {}) {
    const auditId = this.#newId('shra');
    const detailJson = JSON.stringify(detail ?? {});
    this.db.prepare(`INSERT INTO shall_resource_share_audit
      (id, at, event, share_id, tenant_id, account_id, resource_type, resource_id, actor_account_id, detail_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      auditId, at, event, shareRow.id, shareRow.tenant_id, shareRow.account_id,
      shareRow.resource_type, shareRow.resource_id, actorAccountId, detailJson,
    );
    const actor = this.db.prepare('SELECT user_id FROM shall_accounts WHERE id = ?').get(actorAccountId);
    const actions = parseActions(shareRow.actions_json) ?? [];
    const action = event === 'share_created' ? RESOURCE_SHARE_AUDIT_ACTIONS.created : RESOURCE_SHARE_AUDIT_ACTIONS.revoked;
    const payload = {
      shareId: shareRow.id,
      event,
      actorAccountId,
      actorUserId: actor?.user_id ?? null,
      accountId: shareRow.account_id,
      resourceType: shareRow.resource_type,
      resourceId: shareRow.resource_id,
      actions,
      expiresAt: shareRow.expires_at ?? null,
      revokedAt: shareRow.revoked_at ?? null,
      ...detail,
    };
    this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, action, payload_json)
      VALUES (?, ?, ?, ?, ?, ?)`).run(
      auditId, at, shareRow.tenant_id, actor?.user_id ?? null, action, JSON.stringify(payload),
    );
    return auditId;
  }

  #revokeRow(row, actorAccountId, at, detail = {}) {
    const result = this.db.prepare('UPDATE shall_resource_shares SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(at, row.id);
    if (Number(result.changes) !== 1) fail('shares/integrity', 'expected to revoke one unrevoked share row', 500, { shareId: row.id });
    const updated = { ...row, revoked_at: at };
    this.#audit('share_revoked', updated, actorAccountId, at, detail);
    return updated;
  }

  // ----- shareProvider contract ---------------------------------------------------------

  /**
   * PrincipalAuthorizationService shareProvider: `({ accountId, userId, now }) => ShareGrant[]`.
   * Returns ONLY currently valid (unrevoked, unexpired) shares for the exact account; the
   * account-user pair must match a live account in the same tenant as the share row. Any
   * failure (bad input/clock, DB error, corrupt row) fails closed with [].
   *
   * Grant shape: `{accountId, resourceType, resourceId, actions, expiresAt, revokedAt}`.
   */
  shareProvider(input = {}) {
    try {
      if (!isRecord(input)) return [];
      const { accountId, userId, now } = input;
      if (typeof accountId !== 'string' || !accountId || accountId.length > 200) return [];
      let ms;
      if (now === undefined || now === null) ms = this.#clockMs();
      else if (now instanceof Date) ms = now.getTime();
      else if (typeof now === 'number') ms = now;
      else if (typeof now === 'string') ms = Date.parse(now);
      else return [];
      if (!Number.isFinite(ms)) return [];
      if (userId !== undefined && userId !== null && userId !== '' && typeof userId !== 'string') return [];

      const account = this.db.prepare(`SELECT a.id, a.user_id, u.tenant_id, a.status AS account_status, u.status AS user_status
        FROM shall_accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(accountId);
      if (!account || account.account_status !== 'active' || account.user_status !== 'active') return [];
      if (typeof userId === 'string' && userId !== '' && account.user_id !== userId) return [];

      const rows = this.db.prepare(`SELECT s.account_id, s.resource_type, s.resource_id, s.actions_json, s.expires_at, s.revoked_at
        FROM shall_resource_shares s
        WHERE s.account_id = ? AND s.tenant_id = ?
          AND s.revoked_at IS NULL
          AND (s.expires_at IS NULL OR julianday(s.expires_at) > julianday(?))
        ORDER BY s.created_at ASC, s.rowid ASC`).all(accountId, account.tenant_id, new Date(ms).toISOString());

      const grants = [];
      for (const row of rows) {
        if (!RESOURCE_TYPE_SET.has(row.resource_type)) continue;
        const actions = parseActions(row.actions_json);
        if (!actions) continue; // corrupt row: fail closed, never grant anything
        grants.push({
          accountId: row.account_id,
          resourceType: row.resource_type,
          resourceId: row.resource_id,
          actions,
          expiresAt: row.expires_at ?? null,
          revokedAt: null,
        });
      }
      return grants;
    } catch {
      return [];
    }
  }
}

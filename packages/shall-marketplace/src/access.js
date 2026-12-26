// Vanthor Marketplace — P0-MARKETPLACE-AUTHZ pure access policy.
//
// The HTTP layer must build the viewer/actor from a server-verified principal
// (or, only when auth is unconfigured, the legacy local owner). Query strings
// and request bodies never populate any field read below.
//
// Scope semantics (fail closed, least privilege):
//   private   → asset owner only
//   project   → principals with read access to the project (derived from DB)
//   workspace → principals with read access to the workspace (derived from DB)
//   shared    → same-tenant principals (or the legacy local owner)
//   global    → any authenticated principal (the explicit public catalog scope)
//
// These are visibility rules, not creation permissions. Creating an asset in a
// project/workspace scope requires write access to that target; publishing to
// `shared` requires a tenant admin (org_owner/org_admin) and publishing to
// `global` requires the instance owner. See authorizeVisibilityForCreate().

export const VISIBILITY_SCOPES = Object.freeze(['private', 'project', 'workspace', 'shared', 'global']);
export const STATUSES = Object.freeze(['candidate', 'validated', 'published', 'deprecated']);

export const MARKETPLACE_STATUS_TRANSITIONS = Object.freeze({
  candidate: Object.freeze(['validated', 'deprecated']),
  validated: Object.freeze(['published', 'deprecated']),
  published: Object.freeze(['deprecated']),
  deprecated: Object.freeze([]),
});

export const MARKETPLACE_REVIEWER_ROLES = Object.freeze(['reviewer', 'org_owner', 'org_admin']);

const SCOPE_SET = new Set(VISIBILITY_SCOPES);
const STATUS_SET = new Set(STATUSES);

export class MarketplacePolicyError extends Error {
  constructor(code, message, status = 403) {
    super(message);
    this.name = 'MarketplacePolicyError';
    this.code = code;
    this.status = status;
  }
}

const str = (value) => (typeof value === 'string' ? value : '');
const idList = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v) : []);

/** Old viewer shape from the Phase 1 registry API: { scope, scopeId } (kept for compatibility only). */
export function isLegacyViewer(viewer) {
  return Boolean(viewer && viewer.actorId === undefined && typeof viewer.scope === 'string');
}

export function isDerivedViewer(viewer) {
  return Boolean(viewer && typeof viewer.actorId === 'string' && viewer.actorId.length > 0);
}

/**
 * SQL predicate (plus bound params) for one server-derived viewer.
 * `alias` must be the marketplace_assets table/alias in the enclosing query.
 * Throws on an absent/malformed viewer: callers must never fall back to `1=1`.
 */
export function visibilityClause(viewer, { alias = 'marketplace_assets' } = {}) {
  if (!isDerivedViewer(viewer)) {
    throw new MarketplacePolicyError('marketplace/invalid-viewer', 'a server-derived marketplace viewer is required', 500);
  }
  const actorId = viewer.actorId;
  const parts = [`${alias}.visibility_scope = 'global'`];
  const params = [];
  if (viewer.legacyLocal === true) {
    // Auth is unconfigured: the legacy local owner keeps the historical
    // shared-scope visibility but still never sees another owner's private row.
    parts.push(`${alias}.visibility_scope = 'shared'`);
  } else if (str(viewer.tenantId)) {
    parts.push(`(${alias}.visibility_scope = 'shared' AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${alias}.owner AND u.tenant_id = ?))`);
    params.push(viewer.tenantId);
  }
  const workspaceIds = idList(viewer.workspaceIds);
  if (workspaceIds.length) {
    parts.push(`(${alias}.visibility_scope = 'workspace' AND ${alias}.scope_id IN (${workspaceIds.map(() => '?').join(',')}))`);
    params.push(...workspaceIds);
  }
  const projectIds = idList(viewer.projectIds);
  if (projectIds.length) {
    parts.push(`(${alias}.visibility_scope = 'project' AND ${alias}.scope_id IN (${projectIds.map(() => '?').join(',')}))`);
    params.push(...projectIds);
  }
  parts.push(`(${alias}.visibility_scope = 'private' AND (${alias}.owner = ? OR (${alias}.owner IS NULL AND ${alias}.scope_id = ?)))`);
  params.push(actorId, actorId);
  return { sql: `(${parts.join(' OR ')})`, params };
}

/**
 * Pure visibility predicate over a hydrated asset row. `ownerTenantId` is the
 * asset owner's tenant (needed only for the shared scope). Mirrors
 * visibilityClause(); tests assert both agree.
 */
export function assetVisibleTo(asset, viewer, { ownerTenantId = null } = {}) {
  if (!asset || typeof asset !== 'object') return false;
  if (isLegacyViewer(viewer)) {
    const scope = asset.visibility_scope;
    if (scope === 'global' || scope === 'shared') return true;
    return scope === viewer.scope && String(asset.scope_id ?? '') === String(viewer.scopeId ?? '');
  }
  if (!isDerivedViewer(viewer)) return false;
  const scope = asset.visibility_scope;
  if (scope === 'global') return true;
  if (scope === 'shared') {
    if (viewer.legacyLocal === true) return true;
    return Boolean(str(viewer.tenantId) && ownerTenantId && viewer.tenantId === ownerTenantId);
  }
  if (scope === 'workspace') return idList(viewer.workspaceIds).includes(asset.scope_id);
  if (scope === 'project') return idList(viewer.projectIds).includes(asset.scope_id);
  if (scope === 'private') {
    return asset.owner === viewer.actorId || (asset.owner == null && asset.scope_id === viewer.actorId);
  }
  return false;
}

/**
 * Decide whether `actor` may create an asset with the requested visibility.
 * Returns the canonical scopeId to persist (never a client-supplied owner id
 * for private rows; private scopeId is forced to the actor).
 */
export function authorizeVisibilityForCreate({ actor, visibilityScope, scopeId } = {}) {
  if (!actor || typeof actor.actorId !== 'string' || !actor.actorId) {
    throw new MarketplacePolicyError('marketplace/unauthenticated', 'authentication is required', 401);
  }
  const scope = visibilityScope === undefined || visibilityScope === null ? 'private' : String(visibilityScope);
  if (!SCOPE_SET.has(scope)) {
    throw new MarketplacePolicyError('marketplace/invalid-visibility', `invalid visibility scope: ${scope}`, 400);
  }
  const target = String(scopeId ?? '').trim();
  if (scope === 'private') return { visibilityScope: scope, scopeId: actor.actorId };
  if (scope === 'project' || scope === 'workspace') {
    if (!target) throw new MarketplacePolicyError('marketplace/scope-required', `scopeId is required for ${scope}`, 400);
    const writable = scope === 'project' ? idList(actor.projectWriteIds) : idList(actor.workspaceWriteIds);
    if (!writable.includes(target)) {
      throw new MarketplacePolicyError('marketplace/scope-forbidden', `no write access to the requested ${scope} scope`, 403);
    }
    return { visibilityScope: scope, scopeId: target };
  }
  if (scope === 'shared') {
    if (!(actor.isInstanceOwner === true || actor.isTenantAdmin === true)) {
      throw new MarketplacePolicyError('marketplace/visibility-forbidden', 'publishing a shared asset requires a tenant admin', 403);
    }
    return { visibilityScope: scope, scopeId: '' };
  }
  // global: explicit public catalog scope — instance owner only.
  if (!(actor.isInstanceOwner === true)) {
    throw new MarketplacePolicyError('marketplace/visibility-forbidden', 'publishing a global asset requires the instance owner', 403);
  }
  return { visibilityScope: scope, scopeId: '' };
}

/**
 * Authorize one status transition for a visible asset.
 *
 *   candidate → validated   reviewer / tenant admin / instance owner, NEVER the owner
 *   candidate → deprecated  owner, tenant admin (same tenant), instance owner
 *   validated → published   owner, tenant admin (same tenant), instance owner
 *   validated → deprecated  owner, tenant admin (same tenant), instance owner
 *   published → deprecated  owner, tenant admin (same tenant), instance owner
 *   deprecated  → (none)    terminal
 *
 * There is no candidate/published/validated shortcut and no reverse edge.
 * `ownerTenantId` is loaded from the DB by the route; it is never taken from
 * a request. The route has already checked that the asset is visible to the
 * actor (hidden/foreign assets are an indistinct 404 before this point).
 */
export function authorizeStatusTransition({ actor, asset, to, ownerTenantId = null } = {}) {
  if (!actor || typeof actor.actorId !== 'string' || !actor.actorId) {
    throw new MarketplacePolicyError('marketplace/unauthenticated', 'authentication is required', 401);
  }
  if (!asset || typeof asset !== 'object') {
    throw new MarketplacePolicyError('marketplace/not-found', 'asset not found', 404);
  }
  if (!STATUS_SET.has(to)) {
    throw new MarketplacePolicyError('marketplace/invalid-status', `invalid status: ${String(to)}`, 400);
  }
  const from = asset.status;
  const allowedNext = MARKETPLACE_STATUS_TRANSITIONS[from] ?? [];
  if (!allowedNext.includes(to)) {
    throw new MarketplacePolicyError('marketplace/invalid-transition', `status transition ${String(from)} -> ${String(to)} is not allowed`, 409);
  }
  const isOwner = asset.owner === actor.actorId;
  const sameTenant = Boolean(str(actor.tenantId) && ownerTenantId && actor.tenantId === ownerTenantId);
  const tenantAdmin = sameTenant && actor.isTenantAdmin === true;
  const instanceAdmin = actor.isInstanceOwner === true;
  const canManage = isOwner || tenantAdmin || instanceAdmin;
  if (to === 'validated') {
    if (isOwner) throw new MarketplacePolicyError('marketplace/self-approval-forbidden', 'an asset owner cannot validate their own asset', 403);
    const isReviewer = actor.isReviewer === true || tenantAdmin || instanceAdmin;
    if (!isReviewer) throw new MarketplacePolicyError('marketplace/reviewer-required', 'validating an asset requires a reviewer role', 403);
    if (!(sameTenant || instanceAdmin)) throw new MarketplacePolicyError('marketplace/reviewer-required', 'reviewer is outside the asset tenant', 403);
    return { allowed: true, from, to };
  }
  // published / deprecated
  if (!canManage) throw new MarketplacePolicyError('marketplace/owner-only', 'only the asset owner or a tenant admin may change this status', 403);
  return { allowed: true, from, to };
}

// Vanthor Marketplace — P0-MARKETPLACE-AUTHZ server-side actor derivation.
//
// The marketplace route layer never trusts a viewer, scope, owner, role or
// status supplied in a query string or JSON body. This module derives the
// caller's actor from:
//   * a live first-party session context set by the central auth gate
//     (`c.get('authContext')`, populated only from `shall_account_sessions`)
//     re-read from the DB here (account/user status, memberships, roles), or
//   * the legacy local owner ONLY when the auth gate is not active (no auth
//     configured). `authGateEnabled === true` with no context fails closed 401.
//
// From that actor the pure policy module in @shall/shall-marketplace derives
// the visibility predicate and the status-transition decision.
import { randomUUID } from 'node:crypto';
import { roleCan } from '../../../packages/shall-product/src/principalAuthorization.js';

export class MarketplaceAuthError extends Error {
  constructor(code, message, status = 401) {
    super(message);
    this.name = 'MarketplaceAuthError';
    this.code = code;
    this.status = status;
  }
}

const TENANT_ADMIN_ROLES = new Set(['org_owner', 'org_admin']);
const REVIEWER_ROLE = 'reviewer';

/**
 * Resolve the authoritative marketplace actor for this request.
 *
 * @param {object} db canonical store handle
 * @param {object} options
 * @param {object|null} options.authContext central-gate verified session context
 * @param {string|null} options.legacyActorId actorFor(c) result (legacy local owner only)
 * @param {boolean} options.authGateEnabled whether the central session gate is active
 * @param {string|null} options.instanceOwnerUserId DB bootstrap owner user id
 */
export function resolveMarketplaceActor(db, {
  authContext = null, legacyActorId = null, authGateEnabled = false, instanceOwnerUserId = null,
} = {}) {
  if (authContext) {
    const principal = authContext.principal ?? null;
    const accountId = typeof principal?.accountId === 'string' ? principal.accountId : '';
    const userId = typeof principal?.userId === 'string' ? principal.userId : '';
    if (!accountId || !userId) throw new MarketplaceAuthError('marketplace/unauthenticated', 'authentication required', 401);
    // Re-read the account + user + tenant from the DB. A stale/forged context
    // object (or an account suspended after session resolution) is refused.
    const row = db.prepare(`SELECT a.id AS account_id, a.user_id, a.status AS account_status,
        u.tenant_id, u.status AS user_status
      FROM shall_accounts a JOIN users u ON u.id = a.user_id
      WHERE a.id = ? AND a.user_id = ?`).get(accountId, userId);
    if (!row || row.account_status !== 'active' || row.user_status !== 'active') {
      throw new MarketplaceAuthError('marketplace/unauthenticated', 'authentication required', 401);
    }
    // Fresh normalized membership roles, limited to the account's own tenant.
    const membershipRows = db.prepare(`SELECT m.organization_id, r.role
      FROM shall_account_memberships m
      JOIN shall_account_membership_roles r ON r.membership_id = m.id
      JOIN organizations o ON o.id = m.organization_id
      WHERE m.account_id = ? AND m.status = 'active' AND o.tenant_id = ?`).all(accountId, row.tenant_id);
    const roles = [...new Set(membershipRows.map((m) => m.role))].sort();
    const readOrgs = new Set();
    const writeOrgs = new Set();
    for (const membership of membershipRows) {
      if (roleCan(membership.role, 'read')) readOrgs.add(membership.organization_id);
      if (roleCan(membership.role, 'write')) writeOrgs.add(membership.organization_id);
    }
    const workspaceRows = db.prepare(`SELECT w.id, w.org_id FROM workspaces w
      JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ?`).all(row.tenant_id);
    const workspaceIds = workspaceRows.filter((w) => readOrgs.has(w.org_id)).map((w) => w.id);
    const workspaceWriteIds = workspaceRows.filter((w) => writeOrgs.has(w.org_id)).map((w) => w.id);
    const readWorkspaces = new Set(workspaceIds);
    const writeWorkspaces = new Set(workspaceWriteIds);
    const projectRows = db.prepare(`SELECT p.id, p.workspace_id FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ?`).all(row.tenant_id);
    const projectIds = projectRows.filter((p) => readWorkspaces.has(p.workspace_id)).map((p) => p.id);
    const projectWriteIds = projectRows.filter((p) => writeWorkspaces.has(p.workspace_id)).map((p) => p.id);
    return Object.freeze({
      actorId: userId,
      accountId: row.account_id,
      tenantId: row.tenant_id,
      workspaceIds, projectIds, workspaceWriteIds, projectWriteIds,
      roles,
      isReviewer: roles.includes(REVIEWER_ROLE),
      isTenantAdmin: roles.some((role) => TENANT_ADMIN_ROLES.has(role)),
      isInstanceOwner: Boolean(instanceOwnerUserId && userId === instanceOwnerUserId),
      legacyLocal: false,
    });
  }

  if (authGateEnabled) throw new MarketplaceAuthError('marketplace/unauthenticated', 'authentication required', 401);
  const legacyId = typeof legacyActorId === 'string' && legacyActorId ? legacyActorId : '';
  if (!legacyId) throw new MarketplaceAuthError('marketplace/unauthenticated', 'authentication required', 401);
  // Auth is unconfigured: this is the loopback legacy local owner path. It is
  // still scoped to its own private rows; visibility sets come from the DB.
  const legacyUser = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(legacyId);
  const workspaceIds = db.prepare('SELECT id FROM workspaces').all().map((r) => r.id);
  const projectIds = db.prepare('SELECT id FROM projects').all().map((r) => r.id);
  return Object.freeze({
    actorId: legacyId,
    accountId: null,
    tenantId: legacyUser?.tenant_id ?? null,
    workspaceIds, projectIds, workspaceWriteIds: workspaceIds, projectWriteIds: projectIds,
    roles: [],
    isReviewer: false,
    isTenantAdmin: false,
    // The legacy local owner is the operator of an auth-unconfigured instance.
    isInstanceOwner: true,
    legacyLocal: true,
  });
}

/** The tenant id of an asset owner (users.id) loaded from the DB, never a request field. */
export function ownerTenantIdFor(db, asset) {
  const owner = typeof asset?.owner === 'string' ? asset.owner : '';
  if (!owner) return null;
  return db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(owner)?.tenant_id ?? null;
}

/**
 * Append an audit event for an authorized status transition. The payload has
 * ids/statuses only — no asset metadata, description or other content.
 */
export function recordMarketplaceStatusAudit(db, { actor, assetId, from, to } = {}) {
  if (!actor || !assetId) return;
  db.prepare(`INSERT INTO audit_events (id, tenant_id, user_id, action, payload_json)
    VALUES (?,?,?,?,?)`).run(
    randomUUID(), actor.tenantId ?? null, actor.actorId ?? null,
    'marketplace.asset.status_changed',
    JSON.stringify({ assetId, from: from ?? null, to: to ?? null, actorKind: actor.legacyLocal ? 'legacy_local_owner' : 'principal' }),
  );
}

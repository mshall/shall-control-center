// V7.1 P1-08 / SW-531 — app.js wiring for the project-scoped read-only project
// dependency graph route.
//
// Composition only. `projectGraphRoute.js` owns the HTTP/auth contract and
// `projectGraphAdapter.js` owns the SELECT-only SQLite graph mapping. This
// helper builds app.js's seams:
//   - authorizeProjectGraphGate(): the explicit central-auth-gate branch that
//     authorizes `project` `read` through principalAuthz (w58 membership/shares)
//     BEFORE the handler, so an authorized non-owner member is not denied by
//     the instance-owner default fallthrough (and a non-member/foreign caller
//     is rejected before any read).
//   - createV7ProjectGraphReader(): the read-only composition. The real
//     runtime SQLite file is opened `{ readOnly: true }`; an in-memory runtime
//     reuses the already-open connection for a SELECT-only load. Scope is
//     always the single authorized project and server observations are null.
//   - createTrustedProjectScopeResolver(): the handler's optional trusted
//     workspace/repository scope anchor. It is resolved from the server-side
//     project row, the principal's server-derived authorization scope and the
//     project's repository rows — never from the bundle being validated.
//   - registerV7ProjectGraphRoute(): registers the handler (app.all) with the
//     injected server clock and principalAuthz.check() as defense in depth.

import {
  buildProjectGraphBundle,
  buildProjectGraphFromSqlite,
  loadProjectGraphSources,
} from './projectGraphAdapter.js';
import { registerProjectGraphRoute } from './projectGraphRoute.js';

/** The one V7 project graph path shape the central auth gate authorizes. */
export const V7_PROJECT_GRAPH_PATH_PATTERN = /^\/api\/v1\/v7\/projects\/([^/]+)\/graph$/;

/**
 * Explicit central auth-gate branch for GET /api/v1/v7/projects/:id/graph.
 *
 * Returns `undefined` when the request path is not this route (caller keeps
 * its normal fallthrough), `null` when the server-derived principal may read
 * the project (caller proceeds to the handler), or the gate's denial Response.
 * Only the verified `ctx` and the path segment are used — no body, query,
 * header, owner, role or path is consulted.
 */
export function authorizeProjectGraphGate(c, ctx, authzRequire) {
  const match = V7_PROJECT_GRAPH_PATH_PATTERN.exec(c.req.path);
  if (!match) return undefined;
  let projectId = match[1];
  try { projectId = decodeURIComponent(projectId); } catch { /* keep the raw segment; it will not authorize */ }
  return authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
}

/**
 * Build the readProjectGraph(projectId, { now }) dependency for the route
 * handler. `now` is always the handler-supplied canonical ISO clock instant;
 * this helper never reads the ambient clock. Observations are always null:
 * the runtime persists no package/contract evidence after the 67 migrations,
 * so the graph reports explicit missing-evidence unknowns and invents no edge.
 */
export function createV7ProjectGraphReader({ databasePath, db } = {}) {
  return function readProjectGraph(projectId, { now } = {}) {
    const scope = { authorizedProjectIds: [projectId] };
    if (databasePath === ':memory:') {
      // An in-memory store cannot be reopened by a second connection: load the
      // same single-project skeleton through the SELECT-only loader on the
      // already-open runtime handle.
      return buildProjectGraphBundle(loadProjectGraphSources(db, scope), null, { now });
    }
    // Real runtimes: the adapter opens the file with `{ readOnly: true }`.
    return buildProjectGraphFromSqlite(databasePath, scope, null, { now });
  };
}

function hasExactProjectReadShare(principalAuthz, ctx, projectId) {
  if (!principalAuthz || typeof principalAuthz.shareProvider !== 'function') return false;
  const accountId = ctx && ctx.principal ? ctx.principal.accountId : undefined;
  const userId = ctx && ctx.principal ? ctx.principal.userId : undefined;
  if (typeof accountId !== 'string' || accountId === '' || typeof userId !== 'string' || userId === '') return false;
  let grants;
  try {
    // The share provider filters revoked/expired grants and binds the account
    // to the user; it uses the same server auth clock as the authorizer.
    grants = principalAuthz.shareProvider({ accountId, userId });
  } catch {
    return false;
  }
  if (!Array.isArray(grants)) return false;
  return grants.some((grant) => grant !== null && typeof grant === 'object'
    && grant.accountId === accountId
    && grant.resourceType === 'project'
    && grant.resourceId === projectId
    && Array.isArray(grant.actions)
    && grant.actions.includes('read')
    && (grant.revokedAt === undefined || grant.revokedAt === null || grant.revokedAt === ''));
}

/**
 * Build the optional trusted `expectedProjectScope(ctx, projectId)` dependency
 * accepted by projectGraphRoute.js. The handler compares this anchor with the
 * adapter graph's scope before returning anything, so a reader/bundle whose
 * project→workspace/repository scope differs is rejected (500 fixed body).
 *
 * Anchor policy (all IDs are server-derived, none come from the request or the
 * reader bundle):
 *   - workspace: the persisted project row's workspace, accepted only when the
 *     project is inside the principal's server/auth project-read scope AND the
 *     workspace is inside the principal's server/auth workspace-read scope, or
 *     when the account holds an exact direct project-read share for this project
 *     (a project share does not grant its parent workspace).
 *   - repositories: the exact child rows of this project in the repositories
 *     table (sorted, unique).
 * Returns null when any anchor cannot be established; the handler maps that to
 * 500 invalid_configuration and performs no clock read or graph read. SQLite
 * errors are intentionally not swallowed: the route's error mapper classifies
 * them as 503 corrupt/unavailable.
 */
export function createTrustedProjectScopeResolver({ db, principalAuthz } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('createTrustedProjectScopeResolver requires a store with prepare()');
  }
  if (!principalAuthz || typeof principalAuthz.accessibleIds !== 'function') {
    throw new TypeError('createTrustedProjectScopeResolver requires principalAuthz.accessibleIds()');
  }
  return function expectedProjectScope(ctx, projectId) {
    if (typeof projectId !== 'string' || projectId === '') return null;
    const projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId);
    if (!projectRow || projectRow.id !== projectId) return null;
    const workspaceId = projectRow.workspace_id;
    if (typeof workspaceId !== 'string' || workspaceId === '') return null;
    const workspaceRow = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId);
    if (!workspaceRow || workspaceRow.id !== workspaceId) return null;

    const authorizedProjects = principalAuthz.accessibleIds(ctx, { type: 'project', action: 'read' });
    if (!Array.isArray(authorizedProjects) || !authorizedProjects.includes(projectId)) return null;
    const authorizedWorkspaces = principalAuthz.accessibleIds(ctx, { type: 'workspace', action: 'read' });
    if (!Array.isArray(authorizedWorkspaces)) return null;

    const workspaceAnchored = authorizedWorkspaces.includes(workspaceId)
      || hasExactProjectReadShare(principalAuthz, ctx, projectId);
    if (!workspaceAnchored) return null;

    const repoRows = db.prepare('SELECT id FROM repositories WHERE project_id = ? ORDER BY id ASC').all(projectId);
    if (!Array.isArray(repoRows)) return null;
    const seen = new Set();
    const authorizedRepositoryIds = [];
    for (const row of repoRows) {
      if (!row || typeof row.id !== 'string' || row.id === '' || seen.has(row.id)) continue;
      seen.add(row.id);
      authorizedRepositoryIds.push(row.id);
    }
    authorizedRepositoryIds.sort();
    return { authorizedWorkspaceIds: [workspaceId], authorizedRepositoryIds };
  };
}

/**
 * Register GET /api/v1/v7/projects/:projectId/graph on an app whose central
 * auth gate already ran. The route module registers app.all so an authorized
 * caller's non-GET reaches the handler's explicit 405 / Allow: GET response.
 * principalAuthz.check() is the handler's defense-in-depth re-authorization
 * (it reads the session, account, membership, role and share rows again).
 * The expected-scope resolver is the trusted anchor for workspace/repository
 * scope and fails closed when it cannot be established.
 */
export function registerV7ProjectGraphRoute(app, { databasePath, db, now, principalAuthz } = {}) {
  if (!principalAuthz || typeof principalAuthz.check !== 'function') {
    throw new TypeError('registerV7ProjectGraphRoute requires principalAuthz.check()');
  }
  return registerProjectGraphRoute(app, {
    now,
    authorizeProject: (ctx, projectId) => principalAuthz.check(ctx, {
      type: 'project', id: projectId, action: 'read',
    }),
    readProjectGraph: createV7ProjectGraphReader({ databasePath, db }),
    expectedProjectScope: createTrustedProjectScopeResolver({ db, principalAuthz }),
  });
}

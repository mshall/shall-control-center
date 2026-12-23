// V7.1 P1-08 / SW-445 — app.js wiring for the project-scoped read-only project
// health route.
//
// Composition only. `projectHealthRoute.js` owns the HTTP/auth contract and
// `projectHealthAdapter.js` owns the SELECT-only evidence mapping. This helper
// builds app.js's three seams:
//   - authorizeProjectHealthGate(): the explicit central-auth-gate branch that
//     authorizes `project` `read` through principalAuthz (w58 membership/shares)
//     BEFORE the handler, so an authorized non-owner member is not denied by
//     the instance-owner default fallthrough (and a non-member/foreign caller
//     is rejected before any read).
//   - createV7ProjectHealthReader(): the read-only composition. The real
//     runtime SQLite file is opened `{ readOnly: true }`; an in-memory runtime
//     reuses the already-open connection for a SELECT-only load. No request
//     field selects a path, owner, project, clock or evidence set.
//   - registerV7ProjectHealthRoute(): registers the handler (app.all) with an
//     injected clock and principalAuthz.check() as defense in depth.

import {
  assessProjectHealthFromSqlite,
  buildProjectHealthBundle,
  loadProjectHealthSources,
} from './projectHealthAdapter.js';
import { registerProjectHealthRoute } from './projectHealthRoute.js';

/** The one V7 project health path shape the central auth gate authorizes. */
export const V7_PROJECT_HEALTH_PATH_PATTERN = /^\/api\/v1\/v7\/projects\/([^/]+)\/health$/;

/**
 * Explicit central auth-gate branch for GET /api/v1/v7/projects/:id/health.
 *
 * Returns `undefined` when the request path is not this route (caller keeps
 * its normal fallthrough), `null` when the server-derived principal may read
 * the project (caller proceeds to the handler), or the gate's denial Response.
 * Only the verified `ctx` and the path segment are used — no body, query,
 * header, owner, role or path is consulted.
 */
export function authorizeProjectHealthGate(c, ctx, authzRequire) {
  const match = V7_PROJECT_HEALTH_PATH_PATTERN.exec(c.req.path);
  if (!match) return undefined;
  let projectId = match[1];
  try { projectId = decodeURIComponent(projectId); } catch { /* keep the raw segment; it will not authorize */ }
  return authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
}

/**
 * Build the readProjectHealth(projectId, { now }) dependency for the route
 * handler. `now` is always the caller-supplied server clock instant (the
 * handler passes an ISO string); this helper never reads the ambient clock.
 */
export function createV7ProjectHealthReader({ databasePath, db } = {}) {
  return function readProjectHealth(projectId, { now } = {}) {
    if (databasePath === ':memory:') {
      // An in-memory store cannot be reopened by a second connection: load the
      // same project-scoped evidence snapshot through the SELECT-only loader on
      // the already-open runtime handle.
      return buildProjectHealthBundle(loadProjectHealthSources(db, projectId), { now });
    }
    // Real runtimes: the adapter opens the file with `{ readOnly: true }`.
    return assessProjectHealthFromSqlite(databasePath, projectId, { now });
  };
}

/**
 * Register GET /api/v1/v7/projects/:projectId/health on an app whose central
 * auth gate already ran. The route module registers app.all so an authorized
 * caller's non-GET reaches the handler's explicit 405 / Allow: GET response.
 * principalAuthz.check() is the handler's defense-in-depth re-authorization
 * (it reads the session, account, membership, role and share rows again).
 */
export function registerV7ProjectHealthRoute(app, { databasePath, db, now, principalAuthz } = {}) {
  if (!principalAuthz || typeof principalAuthz.check !== 'function') {
    throw new TypeError('registerV7ProjectHealthRoute requires principalAuthz.check()');
  }
  return registerProjectHealthRoute(app, {
    now,
    authorizeProject: (ctx, projectId) => principalAuthz.check(ctx, {
      type: 'project', id: projectId, action: 'read',
    }),
    readProjectHealth: createV7ProjectHealthReader({ databasePath, db }),
  });
}

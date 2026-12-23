// V7.1 P1-08 / SW-431 — owner-only, read-only project health HTTP handler.
//
// Pure/injected transport for the persisted projectHealthAdapter. This file is
// deliberately NOT wired into app.js yet: the Lead owns the app.js / central
// auth-gate integration after review.
//
// Route: GET /api/v1/v7/projects/:projectId/health
//
// Hard boundaries:
//   - read-only: the route only reads through injected functions. The
//     suggested reader is assessProjectHealthFromSqlite(), which opens the
//     SQLite file with `{ readOnly: true }` and only issues SELECTs. Every
//     next action in the report stays a descriptor.
//   - server-derived session only: a verified authContext (the shape the
//     central auth gate stores on the request) is required. Any actor, owner,
//     role, tenant, membership or clock field supplied by the request is
//     ignored. The response actor is derived only from the session principal.
//   - project authorization: an injected authorizeProject(authContext, id)
//     must return { allowed: true }. createProjectMembershipAuthorizer() is the
//     DB-membership implementation for this module: it re-reads the project's
//     organization and the caller's account/active membership/role rows on
//     every call (never from the request). A missing, foreign or non-member
//     project is indistinguishable from not existing (404); archived or a
//     membership whose roles do not grant read gets 403. Wired to
//     principalAuthz.check(ctx, {type:'project', id, action:'read'}) in app.js
//     it has the same w58 semantics (including explicit shares).
//   - GET only: every other method gets 405 with Allow: GET (HEAD is not
//     treated as GET).
//   - injected clock: deps.now() is required and is passed to the reader as
//     `now`. The reader's report.evaluatedAt must equal that injected instant;
//     a mismatch or an invalid clock fails closed. Date.now() is never read
//     here.
//   - content-free: only the adapter's report, provenance and limitation
//     strings are copied into an explicitly allowlisted response. Raw rows,
//     prompt/verification/proactive content, check messages, repository local
//     paths/URLs and request extras are never echoed. Errors return fixed
//     messages/codes (never raw exception text, SQL, ids or paths), and a
//     response that still contains an absolute filesystem path or a known
//     credential-shaped token is withheld with 500.
//   - fail closed: every auth, authorization, method, clock, reader and
//     serialization failure yields a structured JSON error and no partial
//     report.
//
// The only exported HTTP surface is GET /api/v1/v7/projects/:projectId/health.
// The framework-free handler returns { status, headers, body }; the optional
// registerProjectHealthRoute helper is a thin Hono adapter for app.js.

import { roleCan } from '../../../packages/shall-product/src/principalAuthorization.js';
import { WORKSPACE_LIFECYCLE_STATE_KEY } from '../../../packages/shall-product/src/workspaceLifecycle.js';
import {
  PROJECT_HEALTH_SCHEMA,
  PROJECT_HEALTH_VERSION,
  digestProjectHealth,
} from '../../../packages/shall-product/src/projectHealth.js';
import {
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_VERSION,
} from './projectHealthAdapter.js';

export const PROJECT_HEALTH_ROUTE_SCHEMA = 'shall.projectHealthRoute.v1';
export const PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA = 'shall.projectHealthRoute.response.v1';
export const PROJECT_HEALTH_ROUTE_VERSION = 1;
export const PROJECT_HEALTH_ROUTE_METHOD = 'GET';
export const PROJECT_HEALTH_ROUTE_PATH = '/api/v1/v7/projects/:projectId/health';
export const PROJECT_HEALTH_ROUTE_MAX_ID_LENGTH = 160;

export const PROJECT_HEALTH_ROUTE_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  methodNotAllowed: 'project_health_route/method_not_allowed',
  invalidProjectId: 'project_health_route/invalid_project_id',
  notFound: 'authz/not-found',
  forbidden: 'authz/forbidden',
  projectNotFound: 'project_health_route/project_not_found',
  stateUnavailable: 'project_health_route/state_unavailable',
  stateCorrupt: 'project_health_route/state_corrupt',
  invalidConfiguration: 'project_health_route/invalid_configuration',
  invalidAuthorizationResult: 'project_health_route/invalid_authorization_result',
  invalidReaderResult: 'project_health_route/invalid_reader_result',
  unsafeResponse: 'project_health_route/unsafe_response',
  internalError: 'project_health_route/internal_error',
});

/**
 * Honest limits that accompany every successful report. Fixed, content-free
 * strings only: no ids, names, dates, counts or persisted values.
 */
export const PROJECT_HEALTH_ROUTE_LIMITATIONS = Object.freeze([
  'Read-only: this route evaluates persisted project evidence and never writes, repairs, dispatches, approves, schedules or executes anything. Every next action remains a descriptor.',
  'Authorization is enforced server-side from the verified session principal plus DB project/organization membership for the read action. Request-supplied actor, owner, role, tenant or membership fields are ignored.',
  'The route accepts GET only. Any other method is rejected with 405 and Allow: GET; HEAD is not treated as GET.',
  'The evaluation clock is injected by the server through an explicit dependency. Request-supplied timestamps are ignored; an invalid clock fails closed.',
  'Only the adapter report, provenance and limitation strings are copied into the response. Raw rows, prompt/verification/proactive content, check messages, repository local paths/URLs and request extras are never included.',
  'A response that would contain an absolute filesystem path or a credential-shaped token is withheld with 500 instead of being returned.',
  'Evidence is read from SQLite with SELECT-only access. CI, dependency inventory, coverage and security posture are not persisted by the local runtime, so those dimensions remain unknown and are never inferred as healthy.',
  'The response is a point-in-time evaluation without a database snapshot lock. A concurrent writer may change persisted state before the next request.',
  'No history, cache, scheduler or audit row is written by this route; a severity trend is unknown unless a prior snapshot is supplied by the reader (the default SQLite reader supplies none).',
]);

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const EMPTY_HEADERS = Object.freeze({});
const ARCHIVED_STATUS = new Set(['archived', 'deleted', 'revoked']);
const MAX_LIMITATION_LENGTH = 500;
const MAX_LIMITATIONS = 64;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function result(status, body, headers = EMPTY_HEADERS) {
  return { status, headers, body };
}

function errorResult(status, code, message, headers = EMPTY_HEADERS) {
  return result(status, { error: message, code }, { ...NO_STORE_HEADERS, ...headers });
}

function jsonClone(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Auth context (same shape the central auth gate stores on the request)
// ---------------------------------------------------------------------------

/**
 * Validate the server-derived session context injected by the app's auth
 * gate. Returns the content-free actor on success, or a structured 401 result.
 * Request bodies/headers are never consulted for identity.
 */
function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return {
      error: errorResult(401, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired, 'not signed in'),
    };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return {
      error: errorResult(401, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)
    || (principal.status !== undefined && principal.status !== 'active')) {
    return {
      error: errorResult(401, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  // A real resolved session carries the same account id as its principal and
  // no revokedAt marker. Inconsistent or revoked-looking contexts fail closed
  // before any authorization query or read is attempted.
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return {
      error: errorResult(401, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return {
      error: errorResult(401, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  return {
    actor: Object.freeze({
      source: 'verified_session',
      userId: principal.userId,
      accountId: principal.accountId,
    }),
  };
}

// ---------------------------------------------------------------------------
// Project id + injected clock validation
// ---------------------------------------------------------------------------

function normalizeProjectId(value) {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > PROJECT_HEALTH_ROUTE_MAX_ID_LENGTH) return null;
  if (value.trim() !== value) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.includes('/') || value.includes('\\')) return null;
  if (value === '.' || value === '..') return null;
  return value;
}

/** Resolve the injected clock to one canonical ISO instant, or null. */
function injectedNowIso(now) {
  let raw;
  try {
    raw = now();
  } catch {
    return null;
  }
  let ms = NaN;
  if (raw instanceof Date) {
    ms = raw.getTime();
  } else if (typeof raw === 'number') {
    ms = raw;
  } else if (typeof raw === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw.trim())) {
    ms = Date.parse(raw.trim());
  }
  if (!Number.isFinite(ms)) return null;
  // Date.prototype.toISOString throws RangeError outside the ECMAScript Date
  // range. Treat that as an invalid injected clock, not as an internal error.
  if (ms < -8640000000000000 || ms > 8640000000000000) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// DB-membership project authorization (SELECT only)
// ---------------------------------------------------------------------------

function deny(status, code, message) {
  return { allowed: false, status, code, message };
}

/** Fail closed: an unreadable/corrupt workspace lifecycle state = archived. */
function workspaceIsArchived(db, workspaceId) {
  let row;
  try {
    row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_LIFECYCLE_STATE_KEY);
  } catch {
    return true;
  }
  if (!row) return false;
  let parsed;
  try {
    parsed = JSON.parse(row.value_json);
  } catch {
    return true;
  }
  if (!isRecord(parsed)) return true;
  const archived = parsed.archived;
  if (archived === undefined || archived === null) return false;
  if (!isRecord(archived)) return true;
  return Object.prototype.hasOwnProperty.call(archived, workspaceId);
}

/**
 * Create the DB-membership project read authorizer used by app.js/tests.
 *
 * Every call re-reads the rows (no cache): the project (must exist), the user
 * (active, same tenant as the project), the account (active), an active
 * organization membership for the project's organization, and the roles of
 * that membership. Access is granted only when at least one active role grants
 * the `read` action (roleCan from the shared w58 authorization core: all
 * built-in member roles except an unknown/removed role can read). Users without
 * a normalized account row keep the legacy org_members fallback used by the
 * app's membershipRolesForOrg helper.
 *
 * Returns the same decision shape as PrincipalAuthorizationService.check():
 *   { allowed: true, type: 'project', id, action: 'read' }
 *   { allowed: false, status: 403|404, code, message }
 *
 * @param {{ db: { prepare: Function } }} deps
 */
export function createProjectMembershipAuthorizer(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('project health authorizer dependencies must be an object');
  const { db } = deps;
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('project health authorizer requires a db with prepare()');
  }

  return function authorizeProjectHealthRead(authContext, projectId) {
    if (typeof projectId !== 'string' || projectId.length === 0) {
      return deny(404, 'authz/not-found', 'project not found for this principal');
    }
    const principal = isRecord(authContext) && isRecord(authContext.principal) ? authContext.principal : null;
    if (!principal || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)) {
      return deny(401, 'authz/context-required', 'a server-resolved authorization context is required');
    }

    const project = db.prepare(
      'SELECT p.id AS id, p.status AS status, p.workspace_id AS workspace_id, '
      + 'w.org_id AS org_id, o.tenant_id AS tenant_id '
      + 'FROM projects p JOIN workspaces w ON w.id = p.workspace_id '
      + 'JOIN organizations o ON o.id = w.org_id WHERE p.id = ?',
    ).get(projectId);
    if (!project) return deny(404, 'authz/not-found', 'project not found for this principal');

    const user = db.prepare('SELECT id, tenant_id, status FROM users WHERE id = ?').get(principal.userId);
    if (!user) return deny(404, 'authz/not-found', 'project not found for this principal');
    if (!isNonEmptyString(user.tenant_id) || user.tenant_id !== project.tenant_id) {
      return deny(404, 'authz/not-found', 'project not found for this principal');
    }
    if (user.status !== 'active') {
      return deny(403, 'authz/forbidden', 'membership role does not permit read on this project');
    }

    const account = db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(user.id);
    let roles = [];
    if (!account) {
      // Legacy users that have not been projected into a normalized account:
      // the same org_members fallback app.js uses in membershipRolesForOrg.
      const legacy = db.prepare('SELECT org_role FROM org_members WHERE org_id = ? AND user_id = ?')
        .get(project.org_id, user.id);
      if (legacy && isNonEmptyString(legacy.org_role)) roles = [legacy.org_role];
    } else if (account.id !== principal.accountId) {
      return deny(403, 'authz/forbidden', 'membership role does not permit read on this project');
    } else if (account.status !== 'active') {
      return deny(403, 'authz/forbidden', 'membership role does not permit read on this project');
    } else {
      const membership = db.prepare(
        'SELECT id, status FROM shall_account_memberships WHERE account_id = ? AND organization_id = ?',
      ).get(account.id, project.org_id);
      if (membership && membership.status === 'active') {
        roles = db.prepare('SELECT role FROM shall_account_membership_roles WHERE membership_id = ? ORDER BY role ASC')
          .all(membership.id).map((row) => row.role).filter((role) => isNonEmptyString(role));
      }
    }

    if (ARCHIVED_STATUS.has(String(project.status ?? '')) || workspaceIsArchived(db, project.workspace_id)) {
      return deny(403, 'authz/resource-archived', 'project is archived or deleted');
    }

    if (roles.some((role) => roleCan(role, 'read'))) {
      return { allowed: true, type: 'project', id: projectId, action: 'read' };
    }
    if (roles.length > 0) {
      return deny(403, 'authz/forbidden', 'membership role does not permit read on this project');
    }
    return deny(404, 'authz/not-found', 'project not found for this principal');
  };
}

// ---------------------------------------------------------------------------
// Reader result validation + error mapping
// ---------------------------------------------------------------------------

const CORRUPT_CODES = new Set([
  'project_health/invalid_integration_state',
  'project_health/invalid_sources',
  'invalid_input',
  'invalid_health',
  'previous_digest_mismatch',
]);
const UNAVAILABLE_CODES = new Set([
  'project_health/invalid_db',
  'project_health/invalid_db_path',
  'project_health/sqlite_open_failed',
  'project_health/sqlite_read_failed',
]);
const CONFIGURATION_CODES = new Set([
  'missing_clock',
  'invalid_clock',
  'invalid_policy',
  'invalid_previous',
  'invalid_options',
  'project_health/invalid_options',
  'project_health/invalid_project_id',
]);

function rawSqliteFailure(error) {
  const errcode = typeof error?.errcode === 'number' ? error.errcode : null;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (errcode === 26 || errcode === 11 || /not a database|malformed|encrypted/i.test(message)) return 'corrupt';
  if (error?.code === 'ERR_SQLITE_ERROR' || errcode !== null) return 'unavailable';
  return null;
}

function readFailureResult(error) {
  const code = error instanceof Error || isRecord(error) ? error.code : undefined;
  if (code === 'authz/not-found' || code === 'authz/inconsistent-parent' || code === 'authz/unscoped-resource') {
    return errorResult(404, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound,
      'project not found for this principal');
  }
  if (typeof code === 'string' && (code.startsWith('authz/') || code.startsWith('session/')
    || code === 'principal/inactive')) {
    if (code.startsWith('session/') || code === 'authz/context-required') {
      return errorResult(401, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context');
    }
    return errorResult(403, PROJECT_HEALTH_ROUTE_ERROR_CODES.forbidden,
      'project health is not readable for this principal');
  }
  if (code === 'project_health/project_not_found') {
    return errorResult(404, PROJECT_HEALTH_ROUTE_ERROR_CODES.projectNotFound,
      'project health is unavailable: project was not found');
  }
  if (CORRUPT_CODES.has(code)) {
    return errorResult(503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt,
      'project health is unavailable: persisted project evidence failed validation');
  }
  if (UNAVAILABLE_CODES.has(code)) {
    return errorResult(503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable,
      'project health is unavailable: persisted project evidence could not be read');
  }
  if (CONFIGURATION_CODES.has(code)) {
    return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration,
      'project health route is misconfigured');
  }
  const raw = rawSqliteFailure(error);
  if (raw === 'corrupt') {
    return errorResult(503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt,
      'project health is unavailable: persisted project evidence failed validation');
  }
  if (raw === 'unavailable') {
    return errorResult(503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable,
      'project health is unavailable: persisted project evidence could not be read');
  }
  return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.internalError, 'project health route failed');
}

/**
 * Validate the adapter bundle returned by the injected reader. Rejects a
 * non-adapter or inconsistent shape so this route can never serialize an
 * arbitrary payload supplied by a mis-wired dependency. The report's
 * evaluatedAt must be the server-injected instant (the clock is not optional).
 */
function isValidAdapterBundle(bundle, nowIso, projectId) {
  if (!isRecord(bundle)) return false;
  if (bundle.schema !== PROJECT_HEALTH_ADAPTER_SCHEMA) return false;
  if (bundle.version !== PROJECT_HEALTH_ADAPTER_VERSION) return false;
  if (bundle.readOnly !== true) return false;
  const report = bundle.report;
  if (!isRecord(report)) return false;
  if (report.schema !== PROJECT_HEALTH_SCHEMA || report.version !== PROJECT_HEALTH_VERSION) return false;
  if (report.kind !== 'shall.project-health') return false;
  if (typeof report.digest !== 'string' || !/^[0-9a-f]{64}$/.test(report.digest)) return false;
  if (report.evaluatedAt !== nowIso) return false;
  const access = report.access;
  if (!isRecord(access) || access.readOnly !== true || access.executesActions !== false
    || access.mutatesProject !== false || access.grantsAuthorization !== false) return false;
  const provenance = bundle.provenance;
  if (!isRecord(provenance) || provenance.schema !== PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA) return false;
  if (provenance.version !== 1 || provenance.readOnly !== true) return false;
  // A valid bundle for a different project must never be served under this
  // path's project id: bind both the evaluated project and the adapter's
  // provenance to the id whose read was authorized.
  if (!isRecord(report.project) || report.project.id !== projectId) return false;
  if (provenance.projectId !== projectId) return false;
  if (!Array.isArray(bundle.limitations) || bundle.limitations.length === 0) return false;
  if (!bundle.limitations.every((entry) => isNonEmptyString(entry) && entry.length <= MAX_LIMITATION_LENGTH)) return false;
  return true;
}

/**
 * Recompute the canonical report digest and require it to match the supplied
 * digest. A format-valid digest alone is not evidence that the report content
 * is the content the evaluator produced.
 */
function hasValidReportDigest(report) {
  try {
    return digestProjectHealth(report) === report.digest;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Final-content safety net (defense in depth; the adapter is already allowlisted)
// ---------------------------------------------------------------------------

const UNSAFE_PATTERNS = Object.freeze([
  // POSIX absolute paths rooted at a well-known top-level directory.
  /(?:^|[^A-Za-z0-9._-])\/(?:Users|home|tmp|var|etc|private|opt|Applications|Volumes|root|mnt|srv|proc|sys|workspace)\//,
  // Windows drive-qualified paths and file: URIs.
  /(?:^|[^A-Za-z0-9._-])[A-Za-z]:[\\/]/,
  // Home-relative paths.
  /(?:^|[^A-Za-z0-9._-])~[\\/]/,
  // file:/ and file:// URIs.
  /\bfile:\/{1,2}/i,
  // Credential-shaped tokens (same families the evaluator redacts).
  /\bgh[pousr]_[A-Za-z0-9_]{12,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{12,}\b/,
  /\bglpat-[A-Za-z0-9_-]{12,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{12,}\b/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{12,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{10,}/i,
]);

function containsUnsafeText(text) {
  for (const pattern of UNSAFE_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Create the framework-free project health handler.
 *
 * deps:
 *   authorizeProject(authContext, projectId): decision | Promise<decision>
 *     Required. Must return { allowed: true } (e.g. PrincipalAuthorizationService
 *     .check()) for an allowed project read. Suggested implementation:
 *     createProjectMembershipAuthorizer({ db }), or in app.js
 *     (ctx, id) => principalAuthz.check(ctx, { type: 'project', id, action: 'read' }).
 *     Any throw or malformed decision fails closed.
 *   readProjectHealth(projectId, { now }): adapter bundle | Promise<adapter bundle>
 *     Required. In app.js wire it to
 *     (projectId, { now }) => assessProjectHealthFromSqlite(databasePath, projectId, { now })
 *     (opens the file `{ readOnly: true }`) or, for an in-memory store,
 *     buildProjectHealthBundle(loadProjectHealthSources(db, projectId), { now }).
 *   now(): Date | number | zone-qualified ISO string
 *     Required injected clock. No ambient clock is read.
 *
 * The returned handler accepts only { method, authContext, projectId } from
 * its caller: { status, headers, body }.
 */
export function createProjectHealthRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('project health route dependencies must be an object');
  const { authorizeProject, readProjectHealth, now } = deps;
  if (typeof authorizeProject !== 'function') throw new TypeError('authorizeProject must be a function');
  if (typeof readProjectHealth !== 'function') throw new TypeError('readProjectHealth must be a function');
  if (typeof now !== 'function') throw new TypeError('now must be a function (an injected clock is required)');

  return async function handleProjectHealthRequest(request = {}) {
    try {
      const requestRecord = isRecord(request) ? request : {};
      const auth = validateSessionContext(requestRecord.authContext);
      if (auth.error) return auth.error;

      if (requestRecord.method !== PROJECT_HEALTH_ROUTE_METHOD) {
        return errorResult(405, PROJECT_HEALTH_ROUTE_ERROR_CODES.methodNotAllowed,
          'method not allowed; use GET', { allow: PROJECT_HEALTH_ROUTE_METHOD });
      }

      const projectId = normalizeProjectId(requestRecord.projectId);
      if (projectId === null) {
        return errorResult(400, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidProjectId,
          'projectId must be a single non-empty path segment');
      }

      let decision;
      try {
        decision = await authorizeProject(requestRecord.authContext, projectId);
      } catch (error) {
        return readFailureResult(error);
      }
      if (!isRecord(decision)) {
        return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidAuthorizationResult,
          'project health authorization returned an invalid result');
      }
      if (decision.allowed !== true) {
        if (decision.status === 404 || decision.code === 'authz/not-found') {
          return errorResult(404, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound,
            'project not found for this principal');
        }
        return errorResult(403, PROJECT_HEALTH_ROUTE_ERROR_CODES.forbidden,
          'project health is not readable for this principal');
      }

      const nowIso = injectedNowIso(now);
      if (nowIso === null) {
        return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration,
          'project health route has no valid injected clock');
      }

      let bundle;
      try {
        bundle = await readProjectHealth(projectId, { now: nowIso });
      } catch (error) {
        return readFailureResult(error);
      }
      if (!isValidAdapterBundle(bundle, nowIso, projectId)) {
        return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidReaderResult,
          'project health reader returned an invalid result');
      }

      const limitations = [...PROJECT_HEALTH_ROUTE_LIMITATIONS];
      for (const entry of bundle.limitations.slice(0, MAX_LIMITATIONS)) {
        if (!limitations.includes(entry)) limitations.push(entry);
      }

      const body = jsonClone({
        schema: PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA,
        version: PROJECT_HEALTH_ROUTE_VERSION,
        route: {
          method: PROJECT_HEALTH_ROUTE_METHOD,
          path: PROJECT_HEALTH_ROUTE_PATH,
        },
        readOnly: true,
        actor: auth.actor,
        projectId,
        adapter: {
          schema: bundle.schema,
          version: bundle.version,
        },
        report: bundle.report,
        provenance: bundle.provenance,
        limitations,
      });
      if (body === null) {
        return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidReaderResult,
          'project health reader returned an invalid result');
      }
      if (containsUnsafeText(JSON.stringify(body))) {
        return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.unsafeResponse,
          'project health response withheld: unsafe content detected');
      }
      // Content safety is enforced on the allowlisted body before digest
      // binding: an unsafe payload is withheld without ever being returned,
      // even when its digest is stale. Safe-looking stale content is rejected
      // as an invalid reader result.
      if (!hasValidReportDigest(body.report)) {
        return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidReaderResult,
          'project health reader returned an invalid result');
      }
      return result(200, body, NO_STORE_HEADERS);
    } catch {
      return errorResult(500, PROJECT_HEALTH_ROUTE_ERROR_CODES.internalError, 'project health route failed');
    }
  };
}

/**
 * Thin Hono registration adapter for app.js. Registers `all` (not only get)
 * so an authenticated caller sending another method reaches the handler's
 * explicit 405 / Allow: GET response; signed-out, foreign and non-member
 * callers are rejected by the handler's auth and DB-membership checks (and,
 * once wired, by the central auth gate before this handler runs).
 *
 * deps: { authorizeProject, readProjectHealth, now }
 * Returns the framework-free handler for reuse/testing.
 */
export function registerProjectHealthRoute(app, deps) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerProjectHealthRoute requires an app with all(path, handler)');
  }
  const handler = createProjectHealthRouteHandler(deps);
  app.all(PROJECT_HEALTH_ROUTE_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
      projectId: c.req.param('projectId'),
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}

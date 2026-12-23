// V7.1 P1-08 / SW-433 — GET /api/v1/v7/projects/:projectId/graph route handler.
//
// UNWIRED IN THIS SLICE. app.js is owned by the integrator (w428 owns the
// shared auth-route seam); this module is the additive route-handler resource
// the Lead registers after review. It never imports app.js and it reads no
// ambient state: authorization, the graph reader and the clock are injected.
//
// Hard boundaries:
//   - read-only: the handler only calls an injected readProjectGraph(projectId,
//     { now }) that is expected to use projectGraphAdapter's SQLite entry point
//     (new DatabaseSync(path, { readOnly: true }) -> SELECT only). The handler
//     never writes, persists, executes, merges, releases, corrects or schedules.
//   - verified session only: a server-resolved authContext (the shape the
//     central auth gate stores on the request) is required. Request-supplied
//     actor/owner/role/membership/scope/clock fields are ignored. The response
//     actor is derived only from the session principal (userId + accountId).
//   - server-derived project membership: an injected authorizeProject(ctx, id)
//     must return { allowed: true }. Wire it to
//     principalAuthz.check(ctx, { type: 'project', id, action: 'read' }) (or an
//     equivalent DB-membership authorizer). A project the principal cannot see
//     returns 404; an existing project whose membership role denies read
//     returns 403. The check runs before the clock or any graph read.
//   - single-project scope: readProjectGraph is called with the validated path
//     projectId only. The returned adapter bundle must carry exactly that one
//     authorizedProjectIds entry and exactly one workspace; workspace and
//     repository scope ids must be carried by their workspace/repository nodes
//     and by every node's scope fields. An optional trusted
//     expectedProjectScope(ctx, projectId) injection additionally binds the
//     scope to a server-derived allowlist (detects a self-consistent tampered
//     project->workspace row). Other authorized projects are not in scope.
//   - GET only: every other method gets 405 with Allow: GET. HEAD is not GET.
//   - injected clock: deps.now() is required and called once after successful
//     authorization; its canonical ISO instant is passed to the reader. The
//     returned graph.generatedAt and graph.staleness.evaluatedAt must equal it.
//     Date.now() is never read here.
//   - allowlisted/content-free JSON: the response copies only the adapter
//     graph, provenance counters, adapter limitations and fixed route
//     limitations. Extra fields on the injected bundle/graph/provenance are
//     rejected as an invalid reader result. Types, enums, string/array bounds,
//     unique ids, derived counts, referential ids and the digest-covered
//     provenance bounds are re-validated. A final safety net withholds any
//     response that still contains an absolute filesystem path (including any
//     value that begins with "/" and the bare root "/"), a URI, a file URI, a
//     tilde/drive path or a known credential-shaped token. Errors return
//     fixed messages/codes only.
//   - fail closed: every auth, authorization, method, clock, reader and
//     serialization failure yields a structured JSON error and no partial body.
//
// Route: GET /api/v1/v7/projects/:projectId/graph

import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  PROJECT_DEPENDENCY_GRAPH_VERSION,
  PROJECT_GRAPH_AUTO_UNKNOWN_TOKENS,
  PROJECT_GRAPH_CONFIDENCE_LEVELS,
  PROJECT_GRAPH_CONFIDENCE_RANK,
  PROJECT_GRAPH_EDGE_KINDS,
  PROJECT_GRAPH_NODE_KINDS,
  digestProjectDependencyGraph,
} from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_GRAPH_ADAPTER_SCHEMA,
  PROJECT_GRAPH_ADAPTER_VERSION,
  digestProjectGraphProvenance,
} from './projectGraphAdapter.js';

export const PROJECT_GRAPH_ROUTE_SCHEMA = 'shall.projectGraphRoute.v1';
export const PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA = 'shall.projectGraphRoute.response.v1';
export const PROJECT_GRAPH_ROUTE_VERSION = 1;
export const PROJECT_GRAPH_ROUTE_METHOD = 'GET';
export const PROJECT_GRAPH_ROUTE_PATH = '/api/v1/v7/projects/:projectId/graph';
export const PROJECT_GRAPH_ROUTE_MAX_PROJECT_ID_LENGTH = 160;

export const PROJECT_GRAPH_ROUTE_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  methodNotAllowed: 'project_graph_route/method_not_allowed',
  invalidProjectId: 'project_graph_route/invalid_project_id',
  notFound: 'authz/not-found',
  forbidden: 'authz/forbidden',
  stateUnavailable: 'project_graph_route/state_unavailable',
  stateCorrupt: 'project_graph_route/state_corrupt',
  invalidConfiguration: 'project_graph_route/invalid_configuration',
  invalidAuthorizationResult: 'project_graph_route/invalid_authorization_result',
  invalidReaderResult: 'project_graph_route/invalid_reader_result',
  unsafeResponse: 'project_graph_route/unsafe_response',
  internalError: 'project_graph_route/internal_error',
});

/**
 * Honest limits that accompany every successful graph. Fixed, content-free
 * strings only: no ids, names, dates, counts or persisted values.
 */
export const PROJECT_GRAPH_ROUTE_LIMITATIONS = Object.freeze([
  'Read-only: this route returns a dependency graph and never writes, persists, executes, merges, releases, corrects or schedules anything. The graph is a descriptor, not an approval.',
  'Authorization is enforced server-side from the verified session principal through the injected project-read authorizer before any graph read. Request-supplied actor, owner, role, tenant, membership, scope or clock fields are ignored.',
  'The graph covers only the requested project together with its workspace and repositories from SQLite (and server-supplied observations for that project); other authorized projects are outside this single-project view, so cross-project impact is not visible here.',
  'Package and contract evidence is server-supplied through the injected reader. The runtime persists no manifest or contract metadata, so missing evidence produces explicit unknown tokens and no edges and is never inferred from names, paths or URLs.',
  'Adapter-created edges are declared only, never pinned or inferred. Staleness and generated timestamps are computed from the injected clock and observation timestamps; missing validation dates stay null and stale.',
  'Only the adapter graph, allowlisted provenance counters and fixed limitation strings are returned. Raw SQLite rows, descriptions, repository URLs or local paths, raw package manifests, scripts, request extras and secrets are not copied.',
  'The route accepts GET only; every other method is rejected with 405 and Allow: GET. HEAD is not treated as GET.',
  'The graph digest is an unkeyed SHA-256 integrity check over the returned graph contents, not proof of authorship; it detects accidental corruption or a changed graph, not a writer who can rewrite both contents and digest.',
  'A read is not a database snapshot lock; a concurrent writer may change persisted rows before the next request. No cache, history or audit row is written by this route.',
]);

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const EMPTY_HEADERS = Object.freeze({});
const MAX_LIMITATION_LENGTH = 500;
const MAX_LIMITATIONS = 64;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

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
 * Validate the server-derived session context. Returns the content-free actor
 * on success, or a structured 401 result. Request bodies/headers/query are
 * never consulted for identity.
 */
function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return {
      error: errorResult(401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, 'not signed in'),
    };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return {
      error: errorResult(401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)
    || (principal.status !== undefined && principal.status !== 'active')) {
    return {
      error: errorResult(401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  // A real resolved session carries the same account id as its principal and
  // no revokedAt marker. Inconsistent or revoked-looking contexts fail closed
  // before any authorization query or read is attempted.
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return {
      error: errorResult(401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return {
      error: errorResult(401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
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
  if (value.length === 0 || value.length > PROJECT_GRAPH_ROUTE_MAX_PROJECT_ID_LENGTH) return null;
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
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// Error mapping (fixed messages only; raw error text never reaches the caller)
// ---------------------------------------------------------------------------

const UNAVAILABLE_CODES = new Set([
  'project_graph/invalid_db',
  'project_graph/invalid_db_path',
  'project_graph/sqlite_open_failed',
  'project_graph/sqlite_read_failed',
]);
const CONFIGURATION_CODES = new Set([
  'missing_clock',
  'invalid_clock',
  'invalid_policy',
  'invalid_options',
  'invalid_input',
  'invalid_scope',
  'empty_scope',
  'invalid_node_kind',
  'invalid_node_name',
  'invalid_node_owner',
  'invalid_node_team',
  'invalid_node_path',
  'invalid_node_version',
  'invalid_node_revision',
  'missing_node_scope',
  'invalid_node_metadata',
  'invalid_unknowns',
  'invalid_test_commands',
  'invalid_edge_id',
  'invalid_edge_kind',
  'invalid_edge_endpoint',
  'invalid_edge_source',
  'invalid_edge_confidence',
  'invalid_pinned_revision',
  'invalid_last_validated_at',
  'duplicate_node_id',
  'duplicate_edge_id',
  'unknown_edge_endpoint',
]);

const SQLITE_CORRUPTION_MESSAGE = /not a database|database disk image is malformed|malformed database schema|file is encrypted/i;

function sqliteFailureKind(error) {
  const seen = new Set();
  let sawSqlite = false;
  for (let current = error, depth = 0;
    current !== null && typeof current === 'object' && depth < 8 && !seen.has(current);
    current = current.cause, depth += 1) {
    seen.add(current);
    const errcode = typeof current.errcode === 'number' ? current.errcode : null;
    const message = typeof current.message === 'string' ? current.message : '';
    const code = typeof current.code === 'string' ? current.code : '';
    if (errcode === 26 || errcode === 11 || SQLITE_CORRUPTION_MESSAGE.test(message)) return 'corrupt';
    if (errcode !== null || code === 'ERR_SQLITE_ERROR') sawSqlite = true;
  }
  return sawSqlite ? 'unavailable' : null;
}

function failureResult(error) {
  const code = error !== null && typeof error === 'object' ? error.code : undefined;
  if (code === 'authz/not-found' || code === 'authz/inconsistent-parent' || code === 'authz/unscoped-resource') {
    return errorResult(404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound,
      'project not found for this principal');
  }
  if (typeof code === 'string' && (code.startsWith('authz/') || code.startsWith('session/')
    || code === 'principal/inactive')) {
    if (code === 'authz/context-required' || code === 'session/invalid' || code === 'session/revoked'
      || code === 'session/locked' || code === 'principal/inactive') {
      return errorResult(401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context');
    }
    return errorResult(403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden,
      'project graph is not readable for this principal');
  }
  if (code === 'project_graph/empty_authorized_scope') {
    return errorResult(404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound,
      'project not found for this principal');
  }
  if (code === 'project_graph/invalid_sources') {
    return errorResult(503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt,
      'project graph is unavailable: persisted project graph evidence failed validation');
  }
  if (UNAVAILABLE_CODES.has(code)) {
    // A typed SQLite read/open failure keeps its driver errcode and cause. A
    // corrupt container (errcode 26 NOTADB / 11 CORRUPT, or the driver's
    // corruption text on an older wrapper) is a corrupt persisted state, not a
    // generic unavailability. Everything else stays state_unavailable.
    if (sqliteFailureKind(error) === 'corrupt') {
      return errorResult(503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt,
        'project graph is unavailable: persisted project graph evidence failed validation');
    }
    return errorResult(503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable,
      'project graph is unavailable: persisted project graph evidence could not be read');
  }
  if (typeof code === 'string' && code.startsWith('project_graph/')) {
    return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration,
      'project graph route is misconfigured');
  }
  if (CONFIGURATION_CODES.has(code)) {
    return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration,
      'project graph route is misconfigured');
  }
  const raw = sqliteFailureKind(error);
  if (raw === 'corrupt') {
    return errorResult(503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt,
      'project graph is unavailable: persisted project graph evidence failed validation');
  }
  if (raw === 'unavailable') {
    return errorResult(503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable,
      'project graph is unavailable: persisted project graph evidence could not be read');
  }
  return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError, 'project graph route failed');
}

// ---------------------------------------------------------------------------
// Adapter bundle validation: exact v1 shapes, bounded types/enums, derived
// counts, unique + referential ids, digest-covered provenance bounds, and a
// structural (and optionally authorization-anchored) single-project scope.
// ---------------------------------------------------------------------------

const BUNDLE_KEYS = Object.freeze(['schema', 'version', 'readOnly', 'graph', 'provenance', 'provenanceDigest', 'limitations']);
const GRAPH_KEYS = Object.freeze([
  'schema', 'version', 'graphRevision', 'generatedAt', 'visibility', 'scope', 'policy',
  'nodes', 'edges', 'cycles', 'staleness', 'ownership', 'summary', 'corrections', 'digest',
]);
const GRAPH_VISIBILITY_KEYS = Object.freeze([
  'policy', 'ownershipGrantsVisibility', 'restrictedScopePrecedence', 'visibleNodeCount',
]);
const GRAPH_SCOPE_KEYS = Object.freeze([
  'authorizedRepositoryIds', 'authorizedWorkspaceIds', 'authorizedProjectIds',
  'ownershipGrantsVisibility', 'restrictedScopeIdsExposed',
]);
const GRAPH_POLICY_KEYS = Object.freeze(['staleAfterDays']);
const GRAPH_STALENESS_KEYS = Object.freeze([
  'evaluatedAt', 'staleAfterDays', 'staleEdgeIds', 'staleNodeIds', 'staleEdgeCount', 'staleNodeCount',
]);
const GRAPH_OWNERSHIP_KEYS = Object.freeze(['policy', 'byOwner', 'unownedNodeIds']);
const GRAPH_SUMMARY_KEYS = Object.freeze([
  'nodeCount', 'edgeCount', 'nodesByKind', 'edgesByKind', 'confidence',
  'unknownConfidenceEdgeCount', 'unknownConfidenceEdgeIds', 'staleEdgeCount', 'staleNodeCount',
  'cycleCount', 'cyclicNodeCount', 'ownedNodeCount', 'unownedNodeCount',
  'opaqueExcludedNodeCount', 'opaqueExcludedEdgeCount',
]);
const SUMMARY_COUNT_KEYS = Object.freeze([
  'nodeCount', 'edgeCount', 'unknownConfidenceEdgeCount', 'staleEdgeCount', 'staleNodeCount',
  'cycleCount', 'cyclicNodeCount', 'ownedNodeCount', 'unownedNodeCount',
  'opaqueExcludedNodeCount', 'opaqueExcludedEdgeCount',
]);
const NODE_KEYS = Object.freeze([
  'id', 'kind', 'repoId', 'workspaceId', 'projectId', 'name', 'path', 'version', 'revision',
  'previousRevision', 'owner', 'team', 'testCommands', 'unknowns', 'lastValidatedAt', 'stale',
  'staleReasons', 'metadata', 'visibility', 'inCycle',
]);
const NODE_VISIBILITY_KEYS = Object.freeze(['authorized', 'policy']);
const EDGE_KEYS = Object.freeze([
  'id', 'kind', 'from', 'to', 'source', 'confidence', 'confidenceRank', 'pinnedRevision',
  'unknowns', 'lastValidatedAt', 'stale', 'staleReasons', 'inCycle',
]);
const EDGE_SOURCE_KEYS = Object.freeze(['kind', 'ref']);
const CYCLE_KEYS = Object.freeze(['id', 'nodeIds', 'edgeIds', 'length', 'selfLoop']);
const PROVENANCE_KEYS = Object.freeze([
  'schema', 'version', 'readOnly', 'scope', 'observations', 'mapped', 'omitted', 'notes',
]);
const PROVENANCE_SCOPE_KEYS = Object.freeze([
  'projects', 'workspaces', 'repositories', 'excludedProjects', 'excludedWorkspaces', 'excludedRepositories',
]);
const PROVENANCE_OBSERVATIONS_KEYS = Object.freeze([
  'supplied', 'authorized', 'excluded', 'withPackageJson', 'missingManifest',
  'invalidManifest', 'projectsWithoutObservation',
]);
const PROVENANCE_MAPPED_KEYS = Object.freeze([
  'nodes', 'edges', 'projects', 'workspaces', 'repositories', 'manifestNodes', 'packageNodes',
  'contractNodes', 'packageDependencyEdges', 'contractConsumptionEdges',
]);
const PROVENANCE_OMITTED_KEYS = Object.freeze([
  'dependencyNames', 'dependencyEntries', 'packageVersions', 'contracts', 'consumptions',
  'selfDependencies', 'duplicateDependencyDeclarations', 'unresolvedConsumptions',
  'conflictingConsumptions', 'ambiguousPackageNames', 'packageNameMissing',
]);
const EXPECTED_SCOPE_KEYS = Object.freeze(['authorizedWorkspaceIds', 'authorizedRepositoryIds']);
const CONTRACT_NODE_KINDS = Object.freeze(['api_spec', 'event', 'schema']);
const DAY_MS = 24 * 60 * 60 * 1000;

const MAX_NODE_ID_LENGTH = 8192;
const MAX_SCOPE_ID_LENGTH = 2048;
const MAX_NODE_NAME_LENGTH = 512;
const MAX_NODE_PATH_LENGTH = 512;
const MAX_NODE_TEXT_LENGTH = 512;
const MAX_REVISION_LENGTH = 256;
const MAX_TOKEN_LENGTH = 128;
const MAX_METADATA_KEY_LENGTH = 128;
const MAX_METADATA_KEYS = 64;
const MAX_TEST_COMMANDS = 256;
const MAX_UNKNOWN_TOKENS = 256;
const MAX_STALE_REASONS = 16;
const MAX_GRAPH_NODES = 10000;
const MAX_GRAPH_EDGES = 50000;
const MAX_GRAPH_CYCLES = 5000;
const MAX_GRAPH_REPOSITORIES = 1000;
const MAX_OWNER_ENTRIES = 2000;
const MAX_PROVENANCE_NOTES = 64;

const PROJECT_GRAPH_NODE_KIND_SET = new Set(PROJECT_GRAPH_NODE_KINDS);
const PROJECT_GRAPH_EDGE_KIND_SET = new Set(PROJECT_GRAPH_EDGE_KINDS);
const PROJECT_GRAPH_CONFIDENCE_SET = new Set(PROJECT_GRAPH_CONFIDENCE_LEVELS);
const PROJECT_GRAPH_AUTO_UNKNOWN_SET = new Set(PROJECT_GRAPH_AUTO_UNKNOWN_TOKENS);

function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value);
  if (actual.length !== keys.length) return false;
  for (const key of keys) if (!hasOwn(value, key)) return false;
  return true;
}

function isNonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyBoundedString(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && value.trim().length > 0;
}

function isNullableBoundedString(value, maxLength) {
  return value === null || isNonEmptyBoundedString(value, maxLength);
}

function isSortedUniqueStringArray(value, maxItems, maxLength) {
  if (!Array.isArray(value) || value.length > maxItems) return false;
  for (const item of value) if (!isNonEmptyBoundedString(item, maxLength)) return false;
  for (let index = 1; index < value.length; index += 1) if (!(value[index - 1] < value[index])) return false;
  return true;
}

function isStringArrayBounded(value, maxItems, maxLength) {
  if (!Array.isArray(value) || value.length > maxItems) return false;
  for (const item of value) if (!isNonEmptyBoundedString(item, maxLength)) return false;
  return true;
}

function isCanonicalIsoInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && Reflect.construct(Date, [ms]).toISOString() === value;
}

function sameStringList(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isCountRecord(value, keys) {
  if (!hasExactKeys(value, keys)) return false;
  for (const key of keys) if (!isNonNegativeSafeInteger(value[key])) return false;
  return true;
}

function isSortedById(items) {
  for (let index = 1; index < items.length; index += 1) {
    if (!(items[index - 1].id < items[index].id)) return false;
  }
  return true;
}

function isScalar(value) {
  return value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function isGraphNode(value) {
  if (!hasExactKeys(value, NODE_KEYS)) return false;
  if (!hasExactKeys(value.visibility, NODE_VISIBILITY_KEYS)) return false;
  if (value.visibility.authorized !== true || value.visibility.policy !== 'authorized_scope_only') return false;
  if (!isNonEmptyBoundedString(value.id, MAX_NODE_ID_LENGTH)) return false;
  if (typeof value.kind !== 'string' || !PROJECT_GRAPH_NODE_KIND_SET.has(value.kind)) return false;
  if (!isNullableBoundedString(value.repoId, MAX_SCOPE_ID_LENGTH)
    || !isNullableBoundedString(value.workspaceId, MAX_SCOPE_ID_LENGTH)
    || !isNullableBoundedString(value.projectId, MAX_SCOPE_ID_LENGTH)) return false;
  if (!isNonEmptyBoundedString(value.name, MAX_NODE_NAME_LENGTH)) return false;
  if (!isNullableBoundedString(value.path, MAX_NODE_PATH_LENGTH)) return false;
  if (!isNullableBoundedString(value.version, MAX_REVISION_LENGTH)
    || !isNullableBoundedString(value.revision, MAX_REVISION_LENGTH)
    || !isNullableBoundedString(value.previousRevision, MAX_REVISION_LENGTH)) return false;
  if (!isNullableBoundedString(value.owner, MAX_NODE_TEXT_LENGTH)
    || !isNullableBoundedString(value.team, MAX_NODE_TEXT_LENGTH)) return false;
  if (!isSortedUniqueStringArray(value.testCommands, MAX_TEST_COMMANDS, MAX_NODE_NAME_LENGTH)) return false;
  if (!isSortedUniqueStringArray(value.unknowns, MAX_UNKNOWN_TOKENS, MAX_TOKEN_LENGTH)) return false;
  if (!(value.lastValidatedAt === null || isCanonicalIsoInstant(value.lastValidatedAt))) return false;
  if (typeof value.stale !== 'boolean' || typeof value.inCycle !== 'boolean') return false;
  if (!isSortedUniqueStringArray(value.staleReasons, MAX_STALE_REASONS, MAX_TOKEN_LENGTH)) return false;
  if (!isRecord(value.metadata)) return false;
  const metadataKeys = Object.keys(value.metadata);
  if (metadataKeys.length > MAX_METADATA_KEYS) return false;
  for (const key of metadataKeys) {
    if (key.length === 0 || key.length > MAX_METADATA_KEY_LENGTH) return false;
    const item = value.metadata[key];
    if (!isScalar(item)) return false;
    if (typeof item === 'string' && item.length > MAX_NODE_TEXT_LENGTH) return false;
  }
  return true;
}

function isGraphEdge(value) {
  if (!hasExactKeys(value, EDGE_KEYS)) return false;
  if (!hasExactKeys(value.source, EDGE_SOURCE_KEYS)) return false;
  if (!isNonEmptyBoundedString(value.id, MAX_NODE_ID_LENGTH)) return false;
  if (!isNonEmptyBoundedString(value.from, MAX_NODE_ID_LENGTH)
    || !isNonEmptyBoundedString(value.to, MAX_NODE_ID_LENGTH)) return false;
  if (typeof value.kind !== 'string' || !PROJECT_GRAPH_EDGE_KIND_SET.has(value.kind)) return false;
  if (typeof value.confidence !== 'string' || !PROJECT_GRAPH_CONFIDENCE_SET.has(value.confidence)) return false;
  if (value.confidenceRank !== PROJECT_GRAPH_CONFIDENCE_RANK[value.confidence]) return false;
  if (!isNonEmptyBoundedString(value.source.kind, MAX_TOKEN_LENGTH)) return false;
  if (!isNullableBoundedString(value.source.ref, MAX_NODE_ID_LENGTH)) return false;
  if (!isNullableBoundedString(value.pinnedRevision, MAX_REVISION_LENGTH)) return false;
  if (!isSortedUniqueStringArray(value.unknowns, MAX_UNKNOWN_TOKENS, MAX_TOKEN_LENGTH)) return false;
  if (!(value.lastValidatedAt === null || isCanonicalIsoInstant(value.lastValidatedAt))) return false;
  if (typeof value.stale !== 'boolean' || typeof value.inCycle !== 'boolean') return false;
  if (!isSortedUniqueStringArray(value.staleReasons, MAX_STALE_REASONS, MAX_TOKEN_LENGTH)) return false;
  return true;
}

function isProvenance(provenance) {
  if (!hasExactKeys(provenance, PROVENANCE_KEYS)) return false;
  if (provenance.schema !== PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA
    || provenance.version !== PROJECT_GRAPH_ADAPTER_VERSION || provenance.readOnly !== true) return false;
  if (!isCountRecord(provenance.scope, PROVENANCE_SCOPE_KEYS)) return false;
  if (!isCountRecord(provenance.observations, PROVENANCE_OBSERVATIONS_KEYS)) return false;
  if (!isCountRecord(provenance.mapped, PROVENANCE_MAPPED_KEYS)) return false;
  if (!isCountRecord(provenance.omitted, PROVENANCE_OMITTED_KEYS)) return false;
  if (!isStringArrayBounded(provenance.notes, MAX_PROVENANCE_NOTES, MAX_LIMITATION_LENGTH)) return false;
  return true;
}

function countNodesOfKind(nodes, kind) {
  let count = 0;
  for (const node of nodes) if (node.kind === kind) count += 1;
  return count;
}

/** Bounds that are derivable from the graph: the rest of provenance is digest-covered. */
function isProvenanceConsistentWithGraph(provenance, graph) {
  const projects = countNodesOfKind(graph.nodes, 'project');
  const workspaces = countNodesOfKind(graph.nodes, 'workspace');
  const repositories = countNodesOfKind(graph.nodes, 'repository');
  if (provenance.scope.projects !== projects
    || provenance.scope.workspaces !== workspaces
    || provenance.scope.repositories !== repositories) return false;
  if (provenance.mapped.projects !== projects
    || provenance.mapped.workspaces !== workspaces
    || provenance.mapped.repositories !== repositories) return false;
  if (provenance.mapped.nodes !== graph.nodes.length || provenance.mapped.edges !== graph.edges.length) return false;
  if (provenance.mapped.manifestNodes !== countNodesOfKind(graph.nodes, 'manifest')) return false;
  if (provenance.mapped.contractNodes !== graph.nodes.filter((node) => CONTRACT_NODE_KINDS.includes(node.kind)).length) return false;
  const sharedPackages = countNodesOfKind(graph.nodes, 'shared_package');
  // External dependency placeholders are also shared_package nodes; packageNodes
  // counts only package-name nodes, so it is an upper-bounded subset here.
  if (provenance.mapped.packageNodes > sharedPackages) return false;
  if (provenance.mapped.packageDependencyEdges !== graph.edges.filter((edge) => edge.kind === 'depends_on').length) return false;
  if (provenance.mapped.contractConsumptionEdges !== graph.edges.filter((edge) => edge.source.kind === 'contract_observation').length) return false;
  const observations = provenance.observations;
  if (observations.authorized > projects) return false;
  if (observations.projectsWithoutObservation !== projects - observations.authorized) return false;
  if (observations.withPackageJson + observations.missingManifest + observations.invalidManifest !== observations.authorized) return false;
  if (observations.supplied !== observations.authorized + observations.excluded) return false;
  return true;
}

function nodeStaleReasons(lastValidatedAt, nowMs, staleAfterDays) {
  if (lastValidatedAt === null) return ['never_validated'];
  const validatedMs = Date.parse(lastValidatedAt);
  if (validatedMs > nowMs) return ['validation_in_future'];
  if (nowMs - validatedMs > staleAfterDays * DAY_MS) return ['validation_expired'];
  return [];
}

function edgeStaleReasons(edge, targetNode, nowMs, staleAfterDays) {
  const reasons = [];
  if (edge.lastValidatedAt === null) {
    reasons.push('never_validated');
  } else {
    const validatedMs = Date.parse(edge.lastValidatedAt);
    if (validatedMs > nowMs) reasons.push('validation_in_future');
    else if (nowMs - validatedMs > staleAfterDays * DAY_MS) reasons.push('validation_expired');
  }
  const targetRevision = targetNode.revision === undefined ? null : targetNode.revision;
  if (targetRevision === null) {
    reasons.push(edge.pinnedRevision === null ? 'revision_unpinned' : 'revision_unverifiable');
  } else if (edge.pinnedRevision === null) {
    reasons.push('revision_unpinned');
  } else if (edge.pinnedRevision !== targetRevision) {
    reasons.push('revision_mismatch');
  }
  return [...new Set(reasons)].sort(compareCodeUnits);
}

function expectedAutoUnknowns(edge) {
  const auto = [];
  if (edge.confidence === 'unknown') auto.push('confidence_unknown');
  if (edge.source.kind === 'unknown' && edge.source.ref === null) auto.push('source_unknown');
  if (edge.pinnedRevision === null) auto.push('pinned_revision_missing');
  if (edge.lastValidatedAt === null) auto.push('validation_missing');
  return auto.sort(compareCodeUnits);
}

/** Deterministic SCC cycles (Kosaraju, iterative) — mirrors the pure graph core. */
function recomputeCycles(nodes, edges) {
  const ids = nodes.map((node) => node.id).sort(compareCodeUnits);
  const adjacency = new Map(ids.map((id) => [id, []]));
  const reverse = new Map(ids.map((id) => [id, []]));
  for (const edge of edges) {
    adjacency.get(edge.from).push(edge.to);
    reverse.get(edge.to).push(edge.from);
  }
  for (const id of ids) {
    adjacency.get(id).sort(compareCodeUnits);
    reverse.get(id).sort(compareCodeUnits);
  }

  const visited = new Set();
  const finishOrder = [];
  for (const start of ids) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack = [[start, 0]];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const node = frame[0];
      const neighbors = adjacency.get(node);
      if (frame[1] < neighbors.length) {
        const next = neighbors[frame[1]];
        frame[1] += 1;
        if (!visited.has(next)) {
          visited.add(next);
          stack.push([next, 0]);
        }
      } else {
        finishOrder.push(node);
        stack.pop();
      }
    }
  }

  const assigned = new Set();
  const components = [];
  for (let index = finishOrder.length - 1; index >= 0; index -= 1) {
    const start = finishOrder[index];
    if (assigned.has(start)) continue;
    const component = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const node = stack.pop();
      component.push(node);
      for (const next of reverse.get(node)) {
        if (!assigned.has(next)) {
          assigned.add(next);
          stack.push(next);
        }
      }
    }
    component.sort(compareCodeUnits);
    components.push(component);
  }

  const found = [];
  for (const component of components) {
    const memberSet = new Set(component);
    const selfLoop = component.length === 1
      && edges.some((edge) => edge.from === component[0] && edge.to === component[0]);
    if (component.length > 1 || selfLoop) {
      const edgeIds = edges
        .filter((edge) => memberSet.has(edge.from) && memberSet.has(edge.to))
        .map((edge) => edge.id)
        .sort(compareCodeUnits);
      found.push({ nodeIds: component, edgeIds, selfLoop });
    }
  }
  found.sort((left, right) => compareCodeUnits(left.nodeIds[0], right.nodeIds[0]));
  return found.map((cycle, index) => ({
    id: `cycle-${index + 1}`,
    nodeIds: cycle.nodeIds,
    edgeIds: cycle.edgeIds,
    length: cycle.nodeIds.length,
    selfLoop: cycle.selfLoop,
  }));
}

function normalizeExpectedScope(value) {
  if (!isRecord(value) || !hasExactKeys(value, EXPECTED_SCOPE_KEYS)) return null;
  const idsFrom = (input) => {
    if (!Array.isArray(input) || input.length > MAX_GRAPH_REPOSITORIES + 1) return null;
    const set = new Set();
    for (const item of input) {
      if (!isNonEmptyBoundedString(item, MAX_SCOPE_ID_LENGTH)) return null;
      if (item.trim() !== item) return null;
      set.add(item);
    }
    return [...set].sort(compareCodeUnits);
  };
  const workspaces = idsFrom(value.authorizedWorkspaceIds);
  const repositories = idsFrom(value.authorizedRepositoryIds);
  if (workspaces === null || repositories === null || workspaces.length !== 1) return null;
  return { authorizedWorkspaceIds: workspaces, authorizedRepositoryIds: repositories };
}

/**
 * Validate the adapter bundle returned by the injected reader. Returns
 * { limitations } on success or null. Extra/unexpected keys are rejected
 * rather than echoed. Every scalar type/range/enum, unique id, derived count,
 * referential id and digest-covered provenance bound is re-checked so a
 * malformed or tampered reader bundle (even with a re-sealed graph digest)
 * yields 500 invalid_reader_result. expectedScope, when supplied, is the
 * trusted server-derived workspace/repository allowlist for this project.
 */
function validateAdapterBundle(bundle, projectId, nowIso, expectedScope) {
  try {
    if (!hasExactKeys(bundle, BUNDLE_KEYS)) return null;
    if (bundle.schema !== PROJECT_GRAPH_ADAPTER_SCHEMA
      || bundle.version !== PROJECT_GRAPH_ADAPTER_VERSION || bundle.readOnly !== true) return null;
    if (!Array.isArray(bundle.limitations) || bundle.limitations.length === 0
      || bundle.limitations.length > MAX_LIMITATIONS) return null;
    for (const entry of bundle.limitations) {
      if (typeof entry !== 'string' || entry.length === 0 || entry.length > MAX_LIMITATION_LENGTH) return null;
    }
    if (!isProvenance(bundle.provenance)) return null;
    if (typeof bundle.provenanceDigest !== 'string' || !/^[0-9a-f]{64}$/.test(bundle.provenanceDigest)) return null;

    const graph = bundle.graph;
    if (!hasExactKeys(graph, GRAPH_KEYS)) return null;
    if (graph.schema !== PROJECT_DEPENDENCY_GRAPH_SCHEMA
      || graph.version !== PROJECT_DEPENDENCY_GRAPH_VERSION || graph.graphRevision !== 1) return null;
    if (graph.generatedAt !== nowIso) return null;
    if (typeof graph.digest !== 'string' || !/^[0-9a-f]{64}$/.test(graph.digest)) return null;
    if (!Array.isArray(graph.corrections) || graph.corrections.length !== 0) return null;

    if (!hasExactKeys(graph.visibility, GRAPH_VISIBILITY_KEYS)) return null;
    if (graph.visibility.policy !== 'authorized_scope_only'
      || graph.visibility.ownershipGrantsVisibility !== false
      || graph.visibility.restrictedScopePrecedence !== true
      || !isNonNegativeSafeInteger(graph.visibility.visibleNodeCount)) return null;

    if (!hasExactKeys(graph.scope, GRAPH_SCOPE_KEYS)) return null;
    if (!isSortedUniqueStringArray(graph.scope.authorizedRepositoryIds, MAX_GRAPH_REPOSITORIES, MAX_SCOPE_ID_LENGTH)
      || !isSortedUniqueStringArray(graph.scope.authorizedWorkspaceIds, 1, MAX_SCOPE_ID_LENGTH)
      || !isSortedUniqueStringArray(graph.scope.authorizedProjectIds, 1, MAX_SCOPE_ID_LENGTH)) return null;
    if (graph.scope.authorizedProjectIds.length !== 1 || graph.scope.authorizedProjectIds[0] !== projectId) return null;
    if (graph.scope.authorizedWorkspaceIds.length !== 1) return null;
    if (graph.scope.ownershipGrantsVisibility !== false || graph.scope.restrictedScopeIdsExposed !== false) return null;

    if (!hasExactKeys(graph.policy, GRAPH_POLICY_KEYS)) return null;
    if (!isFiniteNumber(graph.policy.staleAfterDays) || graph.policy.staleAfterDays < 0) return null;
    const staleAfterDays = graph.policy.staleAfterDays;

    if (!Array.isArray(graph.nodes) || graph.nodes.length > MAX_GRAPH_NODES) return null;
    if (!Array.isArray(graph.edges) || graph.edges.length > MAX_GRAPH_EDGES) return null;
    if (!Array.isArray(graph.cycles) || graph.cycles.length > MAX_GRAPH_CYCLES) return null;

    const nodeMap = new Map();
    for (const node of graph.nodes) {
      if (!isGraphNode(node)) return null;
      if (nodeMap.has(node.id)) return null;
      nodeMap.set(node.id, node);
    }
    if (!isSortedById(graph.nodes)) return null;

    // F3 — structural single-project scope binding: the only authorized
    // workspace is the one carried by every node; repository scope equals the
    // repository nodes; null-project nodes are workspace nodes only.
    const workspaceId = graph.scope.authorizedWorkspaceIds[0];
    const repositoryScope = new Set(graph.scope.authorizedRepositoryIds);
    const projectNodes = graph.nodes.filter((node) => node.kind === 'project');
    const workspaceNodes = graph.nodes.filter((node) => node.kind === 'workspace');
    const repositoryNodes = graph.nodes.filter((node) => node.kind === 'repository');
    if (projectNodes.length !== 1 || projectNodes[0].projectId !== projectId) return null;
    if (workspaceNodes.length !== 1) return null;
    if (repositoryNodes.length !== repositoryScope.size) return null;
    const repositoryNodeIds = new Set();
    for (const node of graph.nodes) {
      if (node.workspaceId !== workspaceId) return null;
      if (node.kind === 'workspace') {
        if (node.projectId !== null || node.repoId !== null) return null;
      } else if (node.projectId !== projectId) {
        return null;
      }
      if (node.kind === 'repository') {
        if (typeof node.repoId !== 'string' || !repositoryScope.has(node.repoId)) return null;
        if (repositoryNodeIds.has(node.repoId)) return null;
        repositoryNodeIds.add(node.repoId);
      } else if (node.repoId !== null && !repositoryScope.has(node.repoId)) {
        return null;
      }
    }
    if (repositoryNodeIds.size !== repositoryScope.size) return null;

    const edgeMap = new Map();
    for (const edge of graph.edges) {
      if (!isGraphEdge(edge)) return null;
      if (edgeMap.has(edge.id)) return null;
      edgeMap.set(edge.id, edge);
      if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) return null;
    }
    if (!isSortedById(graph.edges)) return null;

    const computedCycles = recomputeCycles(graph.nodes, graph.edges);
    if (graph.cycles.length !== computedCycles.length) return null;
    for (let index = 0; index < computedCycles.length; index += 1) {
      const cycle = graph.cycles[index];
      const expected = computedCycles[index];
      if (!hasExactKeys(cycle, CYCLE_KEYS)) return null;
      if (cycle.id !== expected.id || cycle.length !== expected.length
        || cycle.selfLoop !== expected.selfLoop
        || !sameStringList(cycle.nodeIds, expected.nodeIds)
        || !sameStringList(cycle.edgeIds, expected.edgeIds)) return null;
    }
    const cyclicNodeIds = new Set(computedCycles.flatMap((cycle) => cycle.nodeIds));
    const cyclicEdgeIds = new Set(computedCycles.flatMap((cycle) => cycle.edgeIds));

    const nowMs = Date.parse(nowIso);
    for (const node of graph.nodes) {
      const reasons = nodeStaleReasons(node.lastValidatedAt, nowMs, staleAfterDays);
      if (!sameStringList(node.staleReasons, reasons)) return null;
      if (node.stale !== (reasons.length > 0)) return null;
      if (node.inCycle !== cyclicNodeIds.has(node.id)) return null;
    }
    for (const edge of graph.edges) {
      const target = nodeMap.get(edge.to);
      const reasons = edgeStaleReasons(edge, target, nowMs, staleAfterDays);
      if (!sameStringList(edge.staleReasons, reasons)) return null;
      if (edge.stale !== (reasons.length > 0)) return null;
      if (edge.inCycle !== cyclicEdgeIds.has(edge.id)) return null;
      const expectedAuto = expectedAutoUnknowns(edge);
      const actualAuto = edge.unknowns.filter((token) => PROJECT_GRAPH_AUTO_UNKNOWN_SET.has(token));
      if (!sameStringList(actualAuto, expectedAuto)) return null;
    }

    if (!hasExactKeys(graph.staleness, GRAPH_STALENESS_KEYS)) return null;
    if (graph.staleness.evaluatedAt !== nowIso || graph.staleness.staleAfterDays !== staleAfterDays) return null;
    if (!isNonNegativeSafeInteger(graph.staleness.staleEdgeCount)
      || !isNonNegativeSafeInteger(graph.staleness.staleNodeCount)) return null;
    const staleEdgeIds = graph.edges.filter((edge) => edge.stale).map((edge) => edge.id);
    const staleNodeIds = graph.nodes.filter((node) => node.stale).map((node) => node.id);
    if (!sameStringList(graph.staleness.staleEdgeIds, staleEdgeIds)
      || !sameStringList(graph.staleness.staleNodeIds, staleNodeIds)) return null;
    if (graph.staleness.staleEdgeCount !== staleEdgeIds.length
      || graph.staleness.staleNodeCount !== staleNodeIds.length) return null;

    if (!hasExactKeys(graph.ownership, GRAPH_OWNERSHIP_KEYS)) return null;
    if (graph.ownership.policy !== 'metadata_only_separate_from_visibility') return null;
    if (!Array.isArray(graph.ownership.byOwner) || graph.ownership.byOwner.length > MAX_OWNER_ENTRIES) return null;
    if (!isSortedUniqueStringArray(graph.ownership.unownedNodeIds, MAX_GRAPH_NODES, MAX_NODE_ID_LENGTH)) return null;
    const owners = new Map();
    const unowned = [];
    for (const node of graph.nodes) {
      if (node.owner === null) {
        unowned.push(node.id);
      } else {
        if (!owners.has(node.owner)) owners.set(node.owner, []);
        owners.get(node.owner).push(node.id);
      }
    }
    const ownerNames = [...owners.keys()].sort(compareCodeUnits);
    if (graph.ownership.byOwner.length !== ownerNames.length) return null;
    for (let index = 0; index < ownerNames.length; index += 1) {
      const entry = graph.ownership.byOwner[index];
      if (!hasExactKeys(entry, ['owner', 'nodeIds'])) return null;
      if (entry.owner !== ownerNames[index] || !sameStringList(entry.nodeIds, owners.get(ownerNames[index]))) return null;
    }
    if (!sameStringList(graph.ownership.unownedNodeIds, unowned)) return null;

    if (!hasExactKeys(graph.summary, GRAPH_SUMMARY_KEYS)) return null;
    for (const key of SUMMARY_COUNT_KEYS) {
      if (!isNonNegativeSafeInteger(graph.summary[key])) return null;
    }
    if (!isCountRecord(graph.summary.nodesByKind, PROJECT_GRAPH_NODE_KINDS)
      || !isCountRecord(graph.summary.edgesByKind, PROJECT_GRAPH_EDGE_KINDS)
      || !isCountRecord(graph.summary.confidence, PROJECT_GRAPH_CONFIDENCE_LEVELS)) return null;
    if (!isSortedUniqueStringArray(graph.summary.unknownConfidenceEdgeIds, MAX_GRAPH_EDGES, MAX_NODE_ID_LENGTH)) return null;

    const nodesByKind = Object.fromEntries(PROJECT_GRAPH_NODE_KINDS.map((kind) => [kind, 0]));
    for (const node of graph.nodes) nodesByKind[node.kind] += 1;
    const edgesByKind = Object.fromEntries(PROJECT_GRAPH_EDGE_KINDS.map((kind) => [kind, 0]));
    const confidence = Object.fromEntries(PROJECT_GRAPH_CONFIDENCE_LEVELS.map((level) => [level, 0]));
    const unknownConfidenceEdgeIds = [];
    for (const edge of graph.edges) {
      edgesByKind[edge.kind] += 1;
      confidence[edge.confidence] += 1;
      if (edge.confidence === 'unknown') unknownConfidenceEdgeIds.push(edge.id);
    }
    for (const kind of PROJECT_GRAPH_NODE_KINDS) if (graph.summary.nodesByKind[kind] !== nodesByKind[kind]) return null;
    for (const kind of PROJECT_GRAPH_EDGE_KINDS) if (graph.summary.edgesByKind[kind] !== edgesByKind[kind]) return null;
    for (const level of PROJECT_GRAPH_CONFIDENCE_LEVELS) if (graph.summary.confidence[level] !== confidence[level]) return null;
    if (!sameStringList(graph.summary.unknownConfidenceEdgeIds, unknownConfidenceEdgeIds)) return null;
    if (graph.summary.nodeCount !== graph.nodes.length || graph.summary.edgeCount !== graph.edges.length) return null;
    if (graph.visibility.visibleNodeCount !== graph.nodes.length) return null;
    if (graph.summary.unknownConfidenceEdgeCount !== unknownConfidenceEdgeIds.length) return null;
    if (graph.summary.staleEdgeCount !== staleEdgeIds.length || graph.summary.staleNodeCount !== staleNodeIds.length) return null;
    if (graph.summary.cycleCount !== computedCycles.length || graph.summary.cyclicNodeCount !== cyclicNodeIds.size) return null;
    if (graph.summary.unownedNodeCount !== unowned.length
      || graph.summary.ownedNodeCount !== graph.nodes.length - unowned.length) return null;

    if (!isProvenanceConsistentWithGraph(bundle.provenance, graph)) return null;
    if (digestProjectGraphProvenance(bundle.provenance) !== bundle.provenanceDigest) return null;

    if (expectedScope !== null) {
      if (!sameStringList(graph.scope.authorizedWorkspaceIds, expectedScope.authorizedWorkspaceIds)
        || !sameStringList(graph.scope.authorizedRepositoryIds, expectedScope.authorizedRepositoryIds)) return null;
    }

    if (digestProjectDependencyGraph(graph) !== graph.digest) return null;
    return { limitations: [...bundle.limitations] };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Final-content safety net (defense in depth; the adapter is already allowlisted)
// ---------------------------------------------------------------------------

const UNSAFE_PATTERNS = Object.freeze([
  // Any POSIX-style absolute path with a path segment boundary (two or more
  // segments) anywhere in a string. A string value that begins with "/" is
  // rejected outright by containsUnsafeString (below), which covers the bare
  // root "/" and single-segment well-known roots. The fixed route path is
  // excluded from the scanned object.
  /(?:^|[^A-Za-z0-9._~-])\/(?:[A-Za-z0-9._~@+-]+\/)+[A-Za-z0-9._~@+-]*/,
  // Well-known POSIX roots, with or without a trailing slash (end of string is
  // also a boundary, so a bare root or one followed by punctuation matches).
  /(?:^|[^A-Za-z0-9._-])\/(?:Users|home|tmp|var|etc|private|opt|Applications|Volumes|root|mnt|srv|proc|sys|workspace|workspaces|data|usr|media|run)(?:$|[^A-Za-z0-9._~@+-])/,
  // Windows drive-qualified paths (either slash direction) and UNC paths.
  /[A-Za-z]:[\\/]/,
  /\\\\[A-Za-z0-9._-]+\\/,
  // Tilde home paths.
  /(?:^|[^A-Za-z0-9._-])~[\\/]/,
  // file: URIs (any slash count) and any authority-qualified URI.
  /\bfile:\//i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s"']+/i,
  // Credential-shaped tokens (same families the adapters redact).
  /\bgh[pousr]_[A-Za-z0-9_]{12,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{12,}\b/,
  /\bglpat-[A-Za-z0-9_-]{12,}\b/,
  /\bnpm_[A-Za-z0-9]{20,}\b/,
  /\bpypi-[A-Za-z0-9_-]{20,}\b/,
  /\bxapp-[A-Za-z0-9-]{10,}\b/,
  /\bSG\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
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

function containsUnsafeString(text) {
  // Every POSIX absolute path starts with "/", so any string value that does
  // is withheld: this covers "/", "/workspace", "/Users", "/tmp", "/etc" and
  // any other single- or multi-segment leading-slash form.
  if (text.startsWith('/')) return true;
  return containsUnsafeText(text);
}

// Scan the response field-by-field (string values and object keys) instead of
// one serialized JSON blob, so a leading slash is judged per value. Benign
// mid-string slashes such as "@w460/main" or "acme/main" are left to
// UNSAFE_PATTERNS and stay allowed. The fixed route.path is not scanned.
function containsUnsafeValue(value) {
  if (typeof value === 'string') return containsUnsafeString(value);
  if (Array.isArray(value)) return value.some((entry) => containsUnsafeValue(entry));
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (containsUnsafeString(key) || containsUnsafeValue(entry)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Create the framework-free project graph handler.
 *
 * deps:
 *   authorizeProject(authContext, projectId): decision | Promise<decision>
 *     Required. Must return { allowed: true } (the shape returned by
 *     PrincipalAuthorizationService.check()) for an allowed project read. Wire
 *     it in app.js to
 *     (ctx, id) => principalAuthz.check(ctx, { type: 'project', id, action: 'read' }).
 *     Any throw or malformed decision fails closed before clock/read.
 *   readProjectGraph(projectId, { now }): adapter bundle | Promise<adapter bundle>
 *     Required. Wire it to projectGraphAdapter's SQLite entry point with ONLY
 *     the authorized single-project scope, e.g.
 *       (projectId, { now }) => buildProjectGraphFromSqlite(
 *         databasePath,
 *         { authorizedProjectIds: [projectId] },
 *         serverSideObservationsFor(projectId), // null when none -- never request input
 *         { now },
 *       )
 *     The adapter opens the file with { readOnly: true } and only SELECTs.
 *   now(): Date | number | zone-qualified ISO string
 *     Required injected clock. No ambient clock is read.
 *   expectedProjectScope(authContext, projectId): { authorizedWorkspaceIds,
 *     authorizedRepositoryIds } | Promise<...>
 *     Optional trusted server-derived workspace/repository allowlist for this
 *     project. When supplied, the returned graph scope must exactly match it;
 *     this is what rejects a reader whose project->workspace row was tampered
 *     to another workspace. Without it only structural bundle consistency is
 *     enforced (every scope id must be carried by its node and vice versa).
 *
 * The returned handler accepts only { method, authContext, projectId } from its
 * caller: { status, headers, body }.
 */
export function createProjectGraphRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('project graph route dependencies must be an object');
  const { authorizeProject, readProjectGraph, now, expectedProjectScope } = deps;
  if (typeof authorizeProject !== 'function') throw new TypeError('authorizeProject must be a function');
  if (typeof readProjectGraph !== 'function') throw new TypeError('readProjectGraph must be a function');
  if (typeof now !== 'function') throw new TypeError('now must be a function (an injected clock is required)');
  if (expectedProjectScope !== undefined && expectedProjectScope !== null && typeof expectedProjectScope !== 'function') {
    throw new TypeError('expectedProjectScope must be a function when provided');
  }

  return async function handleProjectGraphRequest(request = {}) {
    try {
      const requestRecord = isRecord(request) ? request : {};
      const auth = validateSessionContext(requestRecord.authContext);
      if (auth.error) return auth.error;

      if (requestRecord.method !== PROJECT_GRAPH_ROUTE_METHOD) {
        return errorResult(405, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed,
          'method not allowed; use GET', { allow: PROJECT_GRAPH_ROUTE_METHOD });
      }

      const projectId = normalizeProjectId(requestRecord.projectId);
      if (projectId === null) {
        return errorResult(400, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId,
          'projectId must be a single non-empty path segment');
      }

      let decision;
      try {
        decision = await authorizeProject(requestRecord.authContext, projectId);
      } catch (error) {
        return failureResult(error);
      }
      if (!isRecord(decision)) {
        return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidAuthorizationResult,
          'project graph authorization returned an invalid result');
      }
      if (decision.allowed !== true) {
        if (decision.status === 404 || decision.code === 'authz/not-found'
          || decision.code === 'authz/inconsistent-parent' || decision.code === 'authz/unscoped-resource') {
          return errorResult(404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound,
            'project not found for this principal');
        }
        return errorResult(403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden,
          'project graph is not readable for this principal');
      }

      let expectedScope = null;
      if (typeof expectedProjectScope === 'function') {
        let rawExpectedScope;
        try {
          rawExpectedScope = await expectedProjectScope(requestRecord.authContext, projectId);
        } catch (error) {
          return failureResult(error);
        }
        expectedScope = normalizeExpectedScope(rawExpectedScope);
        if (expectedScope === null) {
          return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration,
            'project graph route has no valid expected project scope');
        }
      }

      const nowIso = injectedNowIso(now);
      if (nowIso === null) {
        return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration,
          'project graph route has no valid injected clock');
      }

      let bundle;
      try {
        bundle = await readProjectGraph(projectId, { now: nowIso });
      } catch (error) {
        return failureResult(error);
      }
      const validated = validateAdapterBundle(bundle, projectId, nowIso, expectedScope);
      if (validated === null) {
        return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
          'project graph reader returned an invalid result');
      }

      const limitations = [...PROJECT_GRAPH_ROUTE_LIMITATIONS];
      for (const entry of validated.limitations) {
        if (!limitations.includes(entry)) limitations.push(entry);
      }

      const body = jsonClone({
        schema: PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA,
        version: PROJECT_GRAPH_ROUTE_VERSION,
        route: {
          method: PROJECT_GRAPH_ROUTE_METHOD,
          path: PROJECT_GRAPH_ROUTE_PATH,
        },
        readOnly: true,
        actor: auth.actor,
        projectId,
        adapter: {
          schema: bundle.schema,
          version: bundle.version,
        },
        graph: bundle.graph,
        provenance: bundle.provenance,
        limitations,
      });
      if (body === null) {
        return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
          'project graph reader returned an invalid result');
      }
      // The fixed route.path (/api/v1/...) is the only trusted slash-prefixed
      // value; scan every other field (string values and keys) so leading-slash
      // and absolute-path detection does not fire on our own route descriptor.
      const scan = {
        schema: body.schema,
        version: body.version,
        readOnly: body.readOnly,
        actor: body.actor,
        projectId: body.projectId,
        adapter: body.adapter,
        graph: body.graph,
        provenance: body.provenance,
        limitations: body.limitations,
      };
      if (containsUnsafeValue(scan)) {
        return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
          'project graph response withheld: unsafe content detected');
      }
      return result(200, body, NO_STORE_HEADERS);
    } catch {
      return errorResult(500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError, 'project graph route failed');
    }
  };
}

/**
 * Thin Hono registration adapter for app.js. Registers `all` (not only get) so
 * an authenticated caller sending another method reaches the handler's explicit
 * 405 / Allow: GET response. Once wired, the central auth gate also enforces
 * project read before this handler runs.
 *
 * deps: { authorizeProject, readProjectGraph, now, expectedProjectScope? }
 * Returns the framework-free handler for reuse/testing.
 */
export function registerProjectGraphRoute(app, deps) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerProjectGraphRoute requires an app with all(path, handler)');
  }
  const handler = createProjectGraphRouteHandler(deps);
  app.all(PROJECT_GRAPH_ROUTE_PATH, async (c) => {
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

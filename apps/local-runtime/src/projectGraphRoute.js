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
//     authorizedProjectIds entry; the handler rejects a bundle that contains
//     any other project node/edge. Other authorized projects are not in scope.
//   - GET only: every other method gets 405 with Allow: GET. HEAD is not GET.
//   - injected clock: deps.now() is required and called once after successful
//     authorization; its canonical ISO instant is passed to the reader. The
//     returned graph.generatedAt and graph.staleness.evaluatedAt must equal it.
//     Date.now() is never read here.
//   - allowlisted/content-free JSON: the response copies only the adapter
//     graph, provenance counters, adapter limitations and fixed route
//     limitations. Extra fields on the injected bundle/graph/provenance are
//     rejected as an invalid reader result. A final safety net withholds any
//     response that still contains an absolute filesystem path or a known
//     credential-shaped token. Errors return fixed messages/codes only.
//   - fail closed: every auth, authorization, method, clock, reader and
//     serialization failure yields a structured JSON error and no partial body.
//
// Route: GET /api/v1/v7/projects/:projectId/graph

import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  PROJECT_DEPENDENCY_GRAPH_VERSION,
  PROJECT_GRAPH_CONFIDENCE_LEVELS,
  PROJECT_GRAPH_EDGE_KINDS,
  PROJECT_GRAPH_NODE_KINDS,
  digestProjectDependencyGraph,
} from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_GRAPH_ADAPTER_SCHEMA,
  PROJECT_GRAPH_ADAPTER_VERSION,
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
const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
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

function rawSqliteFailure(error) {
  const errcode = typeof error?.errcode === 'number' ? error.errcode : null;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (errcode === 26 || errcode === 11 || /not a database|malformed|encrypted/i.test(message)) return 'corrupt';
  if (error?.code === 'ERR_SQLITE_ERROR' || errcode !== null) return 'unavailable';
  return null;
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
  const raw = rawSqliteFailure(error);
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
// Adapter bundle validation: exact v1 shapes, injected-clock match, digest
// ---------------------------------------------------------------------------

const BUNDLE_KEYS = Object.freeze(['schema', 'version', 'readOnly', 'graph', 'provenance', 'limitations']);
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

function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value);
  if (actual.length !== keys.length) return false;
  for (const key of keys) if (!hasOwn(value, key)) return false;
  return true;
}

function everyFiniteNumber(record, keys) {
  for (const key of keys) if (!isFiniteNumber(record[key])) return false;
  return true;
}

function isScalar(value) {
  return value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function isGraphNode(value, projectId) {
  if (!hasExactKeys(value, NODE_KEYS)) return false;
  if (!hasExactKeys(value.visibility, NODE_VISIBILITY_KEYS)) return false;
  if (!isRecord(value.metadata)) return false;
  for (const item of Object.values(value.metadata)) if (!isScalar(item)) return false;
  if (!isStringArray(value.testCommands) || !isStringArray(value.unknowns)
    || !isStringArray(value.staleReasons)) return false;
  if (typeof value.id !== 'string' || typeof value.kind !== 'string' || typeof value.name !== 'string') return false;
  if (value.projectId !== null && value.projectId !== projectId) return false;
  return true;
}

function isGraphEdge(value) {
  if (!hasExactKeys(value, EDGE_KEYS)) return false;
  if (!hasExactKeys(value.source, EDGE_SOURCE_KEYS)) return false;
  if (!isStringArray(value.unknowns) || !isStringArray(value.staleReasons)) return false;
  return typeof value.id === 'string' && typeof value.from === 'string' && typeof value.to === 'string'
    && typeof value.kind === 'string' && typeof value.confidence === 'string';
}

function isProvenance(provenance) {
  if (!hasExactKeys(provenance, PROVENANCE_KEYS)) return false;
  if (provenance.schema !== PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA
    || provenance.version !== PROJECT_GRAPH_ADAPTER_VERSION || provenance.readOnly !== true) return false;
  if (!hasExactKeys(provenance.scope, PROVENANCE_SCOPE_KEYS)
    || !everyFiniteNumber(provenance.scope, PROVENANCE_SCOPE_KEYS)) return false;
  if (!hasExactKeys(provenance.observations, PROVENANCE_OBSERVATIONS_KEYS)
    || !everyFiniteNumber(provenance.observations, PROVENANCE_OBSERVATIONS_KEYS)) return false;
  if (!hasExactKeys(provenance.mapped, PROVENANCE_MAPPED_KEYS)
    || !everyFiniteNumber(provenance.mapped, PROVENANCE_MAPPED_KEYS)) return false;
  if (!hasExactKeys(provenance.omitted, PROVENANCE_OMITTED_KEYS)
    || !everyFiniteNumber(provenance.omitted, PROVENANCE_OMITTED_KEYS)) return false;
  return isStringArray(provenance.notes);
}

/**
 * Validate the adapter bundle returned by the injected reader. Returns
 * { limitations } on success or null. Extra/unexpected keys are rejected
 * rather than echoed. The graph must be the v1 DTO for exactly this project,
 * generated at the injected instant, with a matching digest.
 */
function validateAdapterBundle(bundle, projectId, nowIso) {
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
    const graph = bundle.graph;
    if (!hasExactKeys(graph, GRAPH_KEYS)) return null;
    if (graph.schema !== PROJECT_DEPENDENCY_GRAPH_SCHEMA
      || graph.version !== PROJECT_DEPENDENCY_GRAPH_VERSION || graph.graphRevision !== 1) return null;
    if (typeof graph.generatedAt !== 'string' || graph.generatedAt !== nowIso) return null;
    if (typeof graph.digest !== 'string' || !/^[0-9a-f]{64}$/.test(graph.digest)) return null;
    if (!Array.isArray(graph.corrections) || graph.corrections.length !== 0) return null;
    if (!hasExactKeys(graph.visibility, GRAPH_VISIBILITY_KEYS)) return null;
    if (graph.visibility.policy !== 'authorized_scope_only'
      || graph.visibility.ownershipGrantsVisibility !== false) return null;
    if (!isFiniteNumber(graph.visibility.visibleNodeCount)) return null;
    if (!hasExactKeys(graph.scope, GRAPH_SCOPE_KEYS)) return null;
    if (!isStringArray(graph.scope.authorizedRepositoryIds)
      || !isStringArray(graph.scope.authorizedWorkspaceIds)
      || !isStringArray(graph.scope.authorizedProjectIds)) return null;
    if (graph.scope.authorizedProjectIds.length !== 1 || graph.scope.authorizedProjectIds[0] !== projectId) return null;
    if (graph.scope.ownershipGrantsVisibility !== false || graph.scope.restrictedScopeIdsExposed !== false) return null;
    if (!hasExactKeys(graph.policy, GRAPH_POLICY_KEYS) || !isFiniteNumber(graph.policy.staleAfterDays)) return null;
    if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || !Array.isArray(graph.cycles)) return null;
    const nodeIds = new Set();
    for (const node of graph.nodes) {
      if (!isGraphNode(node, projectId)) return null;
      if (nodeIds.has(node.id)) return null;
      nodeIds.add(node.id);
    }
    for (const edge of graph.edges) {
      if (!isGraphEdge(edge)) return null;
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) return null;
    }
    for (const cycle of graph.cycles) {
      if (!hasExactKeys(cycle, CYCLE_KEYS)) return null;
      if (!isStringArray(cycle.nodeIds) || !isStringArray(cycle.edgeIds)) return null;
    }
    if (!hasExactKeys(graph.staleness, GRAPH_STALENESS_KEYS)) return null;
    if (graph.staleness.evaluatedAt !== nowIso) return null;
    if (!isFiniteNumber(graph.staleness.staleAfterDays)
      || !isStringArray(graph.staleness.staleEdgeIds)
      || !isStringArray(graph.staleness.staleNodeIds)
      || !isFiniteNumber(graph.staleness.staleEdgeCount)
      || !isFiniteNumber(graph.staleness.staleNodeCount)) return null;
    if (!hasExactKeys(graph.ownership, GRAPH_OWNERSHIP_KEYS)) return null;
    if (!Array.isArray(graph.ownership.byOwner) || !isStringArray(graph.ownership.unownedNodeIds)) return null;
    for (const entry of graph.ownership.byOwner) {
      if (!hasExactKeys(entry, ['owner', 'nodeIds']) || typeof entry.owner !== 'string'
        || !isStringArray(entry.nodeIds)) return null;
    }
    if (!hasExactKeys(graph.summary, GRAPH_SUMMARY_KEYS)) return null;
    if (!everyFiniteNumber(graph.summary, GRAPH_SUMMARY_KEYS.filter((key) => !['nodesByKind', 'edgesByKind', 'confidence', 'unknownConfidenceEdgeIds'].includes(key)))) return null;
    if (!hasExactKeys(graph.summary.nodesByKind, [...PROJECT_GRAPH_NODE_KINDS])
      || !everyFiniteNumber(graph.summary.nodesByKind, PROJECT_GRAPH_NODE_KINDS)) return null;
    if (!hasExactKeys(graph.summary.edgesByKind, [...PROJECT_GRAPH_EDGE_KINDS])
      || !everyFiniteNumber(graph.summary.edgesByKind, PROJECT_GRAPH_EDGE_KINDS)) return null;
    if (!hasExactKeys(graph.summary.confidence, [...PROJECT_GRAPH_CONFIDENCE_LEVELS])
      || !everyFiniteNumber(graph.summary.confidence, PROJECT_GRAPH_CONFIDENCE_LEVELS)) return null;
    if (!isStringArray(graph.summary.unknownConfidenceEdgeIds)) return null;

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
  // POSIX absolute paths rooted at a well-known top-level directory.
  /(?:^|[^A-Za-z0-9._-])\/(?:Users|home|tmp|var|etc|private|opt|Applications|Volumes|root|mnt|srv|proc|sys)\//,
  // Windows drive-qualified paths and file: URIs.
  /[A-Za-z]:\\/,
  /\bfile:\/\//i,
  // Credential-shaped tokens (same families the adapters redact).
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
 *
 * The returned handler accepts only { method, authContext, projectId } from its
 * caller: { status, headers, body }.
 */
export function createProjectGraphRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('project graph route dependencies must be an object');
  const { authorizeProject, readProjectGraph, now } = deps;
  if (typeof authorizeProject !== 'function') throw new TypeError('authorizeProject must be a function');
  if (typeof readProjectGraph !== 'function') throw new TypeError('readProjectGraph must be a function');
  if (typeof now !== 'function') throw new TypeError('now must be a function (an injected clock is required)');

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
      const validated = validateAdapterBundle(bundle, projectId, nowIso);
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
      if (containsUnsafeText(JSON.stringify(body))) {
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
 * deps: { authorizeProject, readProjectGraph, now }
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

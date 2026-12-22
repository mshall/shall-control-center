/**
 * V7.1 P1-08 / V8 PF-03 — pure deterministic authorized project dependency graph.
 *
 * Shared project-intelligence foundation only. This module is a pure core: no
 * filesystem, network, timer, process access, randomness or ambient clock. The
 * caller injects an allowlist of authorized repositories/workspaces/projects
 * and an injected clock (`options.now` or `options.clock`). Records outside the
 * authorized scope are dropped before validation and only an opaque aggregate
 * count survives — no identifier, name, owner, path or edge of a restricted
 * record is ever mirrored in the result.
 *
 * What it builds (read-only data, deeply frozen):
 *   - repository / workspace / project scope nodes, plus manifest, import,
 *     API spec, event, schema, shared package, version constraint, migration
 *     and deployment metadata nodes;
 *   - directed dependency edges `from -> to` (consumer -> dependency) with
 *     provenance `source`, `confidence`, `pinnedRevision`, `unknowns`,
 *     `lastValidatedAt`, derived staleness and cycle membership;
 *   - deterministic SCC cycles, staleness, ownership (kept strictly separate
 *     from visibility) and a canonical digest.
 *
 * What it can assess (pure descriptor only, nothing is executed or merged):
 *   - synthetic contract/API change impact over authorized consumers only:
 *     direct + transitive reverse reachability, path, weakest confidence;
 *   - merge gate: breaking and unknown-compatibility changes block merge,
 *     compatible changes are allowed;
 *   - recommendations for consumer contract tests, coordinated release phases
 *     and a safe rollback plan (provider restore first, consumers in reverse
 *     dependency depth, tests required, never automatic).
 *
 * Corrections are owner-supplied and produce a NEW graph revision with an
 * appended correction record and recomputed digest. Ownership/visibility are
 * not correction-editable fields.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-08
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md PF-03 (deferred V9
 *   implementation; shared project-intelligence foundation only — no V9
 *   feature UI/routes in this module)
 *
 * Import:
 *   import { buildProjectDependencyGraph } from '@shall/shall-product/src/projectDependencyGraph.js';
 */

import { createHash } from 'node:crypto';

export const PROJECT_DEPENDENCY_GRAPH_SCHEMA = 'shall.projectDependencyGraph.v1';
export const PROJECT_DEPENDENCY_GRAPH_CHANGE_SCHEMA = 'shall.projectDependencyGraph.changeImpact.v1';
export const PROJECT_DEPENDENCY_GRAPH_VERSION = 1;

export const PROJECT_GRAPH_NODE_KINDS = Object.freeze([
  'repository',
  'workspace',
  'project',
  'manifest',
  'import',
  'api_spec',
  'event',
  'schema',
  'shared_package',
  'version_constraint',
  'migration',
  'deployment',
]);

export const PROJECT_GRAPH_EDGE_KINDS = Object.freeze([
  'depends_on',
  'imports',
  'consumes_api',
  'consumes_event',
  'uses_schema',
  'migrates_schema',
  'constrains_version',
  'deploys',
  'validates',
]);

export const PROJECT_GRAPH_CONFIDENCE_LEVELS = Object.freeze(['pinned', 'declared', 'inferred', 'unknown']);
export const PROJECT_GRAPH_CONFIDENCE_RANK = Object.freeze({ pinned: 3, declared: 2, inferred: 1, unknown: 0 });

/** Tokens the graph derives from edge metadata. Declared tokens with these names are recomputed. */
export const PROJECT_GRAPH_AUTO_UNKNOWN_TOKENS = Object.freeze([
  'confidence_unknown',
  'source_unknown',
  'pinned_revision_missing',
  'validation_missing',
]);

export const PROJECT_GRAPH_CHANGE_COMPATIBILITIES = Object.freeze(['breaking', 'compatible', 'unknown']);

export const PROJECT_GRAPH_BREAKING_CHANGE_KINDS = Object.freeze([
  'remove',
  'remove_endpoint',
  'remove_field',
  'remove_event',
  'remove_schema_field',
  'rename',
  'rename_field',
  'rename_endpoint',
  'type_change',
  'change_type',
  'narrow',
  'narrow_type',
  'restrict',
  'make_required',
  'add_required',
  'add_required_field',
  'remove_enum_value',
  'enum_remove',
  'change_semantics',
  'incompatible',
]);

export const PROJECT_GRAPH_COMPATIBLE_CHANGE_KINDS = Object.freeze([
  'add',
  'add_endpoint',
  'add_field',
  'add_optional',
  'add_optional_field',
  'add_event',
  'add_enum_value',
  'enum_add',
  'deprecate',
  'widen',
  'widen_type',
  'relax',
  'documentation',
  'docs',
  'fix_description',
  'compatible',
]);

export const PROJECT_GRAPH_EDGE_CORRECTION_FIELDS = Object.freeze([
  'confidence',
  'source',
  'pinnedRevision',
  'lastValidatedAt',
  'unknowns',
]);

export const DEFAULT_PROJECT_GRAPH_POLICY = Object.freeze({ staleAfterDays: 30 });

export const PROJECT_GRAPH_ACCESS = Object.freeze({
  scopePolicy: 'authorized_scope_only',
  ownershipGrantsVisibility: false,
  restrictedScopePrecedence: true,
  automaticActions: false,
});

export class ProjectDependencyGraphError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProjectDependencyGraphError';
    this.code = code;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

const NODE_KIND_ALIASES = Object.freeze({
  repo: 'repository',
  repositories: 'repository',
  repositories_node: 'repository',
  workspace: 'workspace',
  workspaces: 'workspace',
  project: 'project',
  projects: 'project',
  manifest: 'manifest',
  manifests: 'manifest',
  import: 'import',
  imports: 'import',
  source_import: 'import',
  api: 'api_spec',
  api_spec: 'api_spec',
  api_specs: 'api_spec',
  apispec: 'api_spec',
  contract: 'api_spec',
  event: 'event',
  events: 'event',
  schema: 'schema',
  schemas: 'schema',
  shared_package: 'shared_package',
  shared_packages: 'shared_package',
  sharedpackage: 'shared_package',
  package: 'shared_package',
  version_constraint: 'version_constraint',
  version_constraints: 'version_constraint',
  versionconstraint: 'version_constraint',
  constraint: 'version_constraint',
  migration: 'migration',
  migrations: 'migration',
  deployment: 'deployment',
  deployments: 'deployment',
  deploy: 'deployment',
});

const EDGE_KIND_ALIASES = Object.freeze({
  depends: 'depends_on',
  depends_on: 'depends_on',
  dependency: 'depends_on',
  import: 'imports',
  imports: 'imports',
  consumes_api: 'consumes_api',
  consume_api: 'consumes_api',
  consumes_event: 'consumes_event',
  consume_event: 'consumes_event',
  uses_schema: 'uses_schema',
  use_schema: 'uses_schema',
  consumes_schema: 'uses_schema',
  migrates_schema: 'migrates_schema',
  migrate_schema: 'migrates_schema',
  migration: 'migrates_schema',
  migrates: 'migrates_schema',
  constrains_version: 'constrains_version',
  constrains: 'constrains_version',
  version_constraint: 'constrains_version',
  deploy: 'deploys',
  deploys: 'deploys',
  deployment: 'deploys',
  validates: 'validates',
  validate: 'validates',
});

function fail(code, message) {
  throw new ProjectDependencyGraphError(code, message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function requireNonEmptyString(value, code, label) {
  if (typeof value !== 'string' || value.trim() === '') fail(code, `${label} must be a non-empty string`);
  return value.trim();
}

function normalizeLooseKind(value) {
  if (typeof value !== 'string') return null;
  return value.trim().toLowerCase().replace(/[-\s]+/g, '_');
}

function looseNodeKind(value) {
  const kind = normalizeLooseKind(value);
  if (kind === null) return null;
  const alias = NODE_KIND_ALIASES[kind] ?? kind;
  return PROJECT_GRAPH_NODE_KINDS.includes(alias) ? alias : null;
}

function edgeKindOf(value) {
  const kind = normalizeLooseKind(value);
  if (kind === null) return null;
  const alias = EDGE_KIND_ALIASES[kind] ?? kind;
  return PROJECT_GRAPH_EDGE_KINDS.includes(alias) ? alias : null;
}

function normalizeUnknowns(value) {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list)) fail('invalid_unknowns', 'unknowns must be an array of non-empty strings');
  const out = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || item.trim() === '') fail('invalid_unknowns', 'unknown tokens must be non-empty strings');
    out.add(item.trim());
  }
  return [...out].sort(cmpStr);
}

function normalizeStringList(value, code, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(code, `${label} must be an array of strings`);
  const out = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') fail(code, `${label} must contain non-empty strings`);
    out.add(item.trim());
  }
  return [...out].sort(cmpStr);
}

function zeroCounts(keys) {
  const out = {};
  for (const key of keys) out[key] = 0;
  return out;
}

function timeMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim() !== '') return Date.parse(value);
  return NaN;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function resolveNow(options) {
  if (!isRecord(options)) fail('invalid_options', 'options must be an object');
  let value;
  if (options.now !== undefined) value = options.now;
  else if (options.clock !== undefined) {
    if (typeof options.clock !== 'function') fail('invalid_clock', 'options.clock must be a function');
    try {
      value = options.clock();
    } catch {
      fail('invalid_clock', 'options.clock threw');
    }
  } else {
    fail('missing_clock', 'an injected clock is required: pass options.now or options.clock');
  }
  const ms = timeMs(value);
  if (!Number.isFinite(ms)) fail('invalid_clock', 'injected clock must resolve to a valid timestamp');
  return ms;
}

function normalizeStaleAfterDays(value) {
  if (value === undefined || value === null) return DEFAULT_PROJECT_GRAPH_POLICY.staleAfterDays;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('invalid_policy', 'staleAfterDays must be a non-negative finite number');
  }
  return value;
}

function resolvePolicy(options) {
  if (!isRecord(options)) fail('invalid_options', 'options must be an object');
  if (options.policy !== undefined && options.policy !== null && !isRecord(options.policy)) {
    fail('invalid_policy', 'options.policy must be an object');
  }
  const raw = options.staleAfterDays ?? options.policy?.staleAfterDays;
  const staleAfterDays = normalizeStaleAfterDays(raw);
  return { staleAfterDays, staleAfterMs: staleAfterDays * DAY_MS };
}

function readIdList(value, code, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(code, `${label} must be an array of identifiers`);
  const out = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') fail(code, `${label} must contain non-empty string identifiers`);
    out.add(item.trim());
  }
  return [...out].sort(cmpStr);
}

function normalizeScope(scope) {
  if (!isRecord(scope)) fail('missing_scope', 'scope is required');
  const authorizedRepoList = readIdList(
    scope.authorizedRepoIds ?? scope.authorizedRepositoryIds ?? scope.authorizedRepositories,
    'invalid_scope',
    'authorizedRepoIds',
  );
  const authorizedWorkspaceList = readIdList(
    scope.authorizedWorkspaceIds ?? scope.authorizedWorkspaces,
    'invalid_scope',
    'authorizedWorkspaceIds',
  );
  const authorizedProjectList = readIdList(
    scope.authorizedProjectIds ?? scope.authorizedProjects,
    'invalid_scope',
    'authorizedProjectIds',
  );
  const restrictedRepoList = readIdList(
    scope.restrictedRepoIds ?? scope.restrictedRepositoryIds ?? scope.restrictedRepositories,
    'invalid_scope',
    'restrictedRepoIds',
  );
  const restrictedWorkspaceList = readIdList(
    scope.restrictedWorkspaceIds ?? scope.restrictedWorkspaces,
    'invalid_scope',
    'restrictedWorkspaceIds',
  );
  const restrictedProjectList = readIdList(
    scope.restrictedProjectIds ?? scope.restrictedProjects,
    'invalid_scope',
    'restrictedProjectIds',
  );
  if (authorizedRepoList.length === 0 && authorizedWorkspaceList.length === 0 && authorizedProjectList.length === 0) {
    fail('empty_scope', 'at least one authorized repository, workspace or project is required');
  }
  return {
    authorizedRepoList,
    authorizedWorkspaceList,
    authorizedProjectList,
    restrictedRepoList,
    restrictedWorkspaceList,
    restrictedProjectList,
    authorizedRepoIds: new Set(authorizedRepoList),
    authorizedWorkspaceIds: new Set(authorizedWorkspaceList),
    authorizedProjectIds: new Set(authorizedProjectList),
    restrictedRepoIds: new Set(restrictedRepoList),
    restrictedWorkspaceIds: new Set(restrictedWorkspaceList),
    restrictedProjectIds: new Set(restrictedProjectList),
  };
}

/** Read a scope field without throwing: `null` = absent, `undefined` = invalid. */
function looseScopeId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return undefined;
}

function looseScopeFields(record) {
  const repoId = looseScopeId(record.repoId);
  const workspaceId = looseScopeId(record.workspaceId);
  const projectId = looseScopeId(record.projectId);
  if (repoId === undefined || workspaceId === undefined || projectId === undefined) return null;
  const kind = looseNodeKind(record.kind ?? record.type);
  const id = typeof record.id === 'string' && record.id.trim() !== '' ? record.id.trim() : null;
  return {
    kind,
    id,
    repoId: repoId ?? (kind === 'repository' ? id : null),
    workspaceId: workspaceId ?? (kind === 'workspace' ? id : null),
    projectId: projectId ?? (kind === 'project' ? id : null),
  };
}

/**
 * Authorization gate. Repository allowlisting is mandatory for any record that
 * carries a repository id; workspace/project allowlists only grant nodes that
 * carry no repository id and additionally narrow records when supplied.
 * Restricted lists always win, including when an id is also allowlisted.
 */
function isAuthorizedRecord(record, auth) {
  if (!isRecord(record)) return false;
  const fields = looseScopeFields(record);
  if (fields === null) return false;
  if (fields.repoId !== null) {
    if (auth.restrictedRepoIds.has(fields.repoId)) return false;
    if (!auth.authorizedRepoIds.has(fields.repoId)) return false;
    if (fields.workspaceId !== null && auth.authorizedWorkspaceIds.size > 0 && !auth.authorizedWorkspaceIds.has(fields.workspaceId)) return false;
    if (fields.projectId !== null && auth.authorizedProjectIds.size > 0 && !auth.authorizedProjectIds.has(fields.projectId)) return false;
    return true;
  }
  if (fields.workspaceId !== null) {
    if (auth.restrictedWorkspaceIds.has(fields.workspaceId)) return false;
    return auth.authorizedWorkspaceIds.has(fields.workspaceId);
  }
  if (fields.projectId !== null) {
    if (auth.restrictedProjectIds.has(fields.projectId)) return false;
    return auth.authorizedProjectIds.has(fields.projectId);
  }
  return false;
}

function isAuthorizedEdge(record, nodeMap, auth) {
  if (!isRecord(record)) return false;
  if (record.repoId !== undefined && record.repoId !== null) {
    // An edge that carries its own repository scope must satisfy the same gate
    // as a node (and is dropped when that repository is restricted).
    if (!isAuthorizedRecord({ id: typeof record.id === 'string' ? record.id : 'edge', kind: 'import', repoId: record.repoId, workspaceId: record.workspaceId, projectId: record.projectId }, auth)) {
      return false;
    }
  }
  return typeof record.from === 'string' && typeof record.to === 'string' && nodeMap.has(record.from) && nodeMap.has(record.to);
}

function optionalStringField(value, code, label, { allowNumber = false } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (allowNumber && typeof value === 'number' && Number.isFinite(value)) return String(value);
  fail(code, `${label} must be a non-empty string${allowNumber ? ' or number' : ''}`);
}

function normalizeSource(value) {
  if (value === undefined || value === null) return { kind: 'unknown', ref: null };
  if (typeof value === 'string') {
    const ref = value.trim();
    return ref === '' ? { kind: 'unknown', ref: null } : { kind: 'reference', ref };
  }
  if (!isRecord(value)) fail('invalid_edge_source', 'edge source must be a string or object');
  const rawKind = value.kind ?? value.type ?? 'unknown';
  if (typeof rawKind !== 'string' || rawKind.trim() === '') fail('invalid_edge_source', 'edge source kind must be a non-empty string');
  const refRaw = value.ref ?? value.path ?? value.file ?? null;
  let ref = null;
  if (refRaw !== null && refRaw !== undefined) {
    if (typeof refRaw !== 'string' || refRaw.trim() === '') fail('invalid_edge_source', 'edge source ref must be a non-empty string');
    ref = refRaw.trim();
  }
  return { kind: rawKind.trim().toLowerCase(), ref };
}

function sourceIsUnknown(source) {
  return source.kind === 'unknown' && source.ref === null;
}

function normalizeConfidence(value) {
  if (value === undefined || value === null || value === '') return 'unknown';
  if (typeof value !== 'string') fail('invalid_edge_confidence', 'edge confidence must be a string');
  const confidence = value.trim().toLowerCase();
  if (!PROJECT_GRAPH_CONFIDENCE_LEVELS.includes(confidence)) {
    fail('invalid_edge_confidence', `edge confidence must be one of: ${PROJECT_GRAPH_CONFIDENCE_LEVELS.join(', ')}`);
  }
  return confidence;
}

function normalizeRevisionValue(value, code, label) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  fail(code, `${label} must be a non-empty string, finite number or null`);
}

function sanitizeMetadata(value) {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) fail('invalid_node_metadata', 'node metadata must be an object of scalar values');
  const out = {};
  for (const key of Object.keys(value).sort(cmpStr)) {
    const item = value[key];
    const scalar = item === null
      || typeof item === 'string'
      || typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item));
    if (!scalar) fail('invalid_node_metadata', `node metadata.${key} must be a scalar value`);
    out[key] = item;
  }
  return out;
}

function validationStaleReasons(lastValidatedAtMs, nowMs, staleAfterMs) {
  if (lastValidatedAtMs === null) return ['never_validated'];
  if (lastValidatedAtMs > nowMs) return ['validation_in_future'];
  if (nowMs - lastValidatedAtMs > staleAfterMs) return ['validation_expired'];
  return [];
}

function normalizeNode(raw, nowMs, staleAfterMs) {
  const id = requireNonEmptyString(raw.id, 'invalid_node_id', 'node id');
  const kind = looseNodeKind(raw.kind ?? raw.type);
  if (kind === null) fail('invalid_node_kind', `node ${id} has an unsupported kind`);
  const fields = looseScopeFields({ ...raw, id, kind });
  if (fields === null || (fields.repoId === null && fields.workspaceId === null && fields.projectId === null)) {
    fail('missing_node_scope', `node ${id} must carry a repoId, workspaceId or projectId`);
  }
  const nameRaw = raw.name ?? raw.title ?? id;
  const name = requireNonEmptyString(nameRaw, 'invalid_node_name', `node ${id} name`);
  const lastValidatedAtRaw = raw.lastValidatedAt;
  const lvMs = timeMs(lastValidatedAtRaw);
  if (lastValidatedAtRaw !== undefined && lastValidatedAtRaw !== null && !Number.isFinite(lvMs)) {
    fail('invalid_last_validated_at', `node ${id} lastValidatedAt must be a valid date`);
  }
  const staleReasons = validationStaleReasons(lvMs, nowMs, staleAfterMs).sort(cmpStr);
  const owner = optionalStringField(raw.owner, 'invalid_node_owner', `node ${id} owner`);
  const team = optionalStringField(raw.team, 'invalid_node_team', `node ${id} team`);
  return {
    id,
    kind,
    repoId: fields.repoId,
    workspaceId: fields.workspaceId,
    projectId: fields.projectId,
    name,
    path: optionalStringField(raw.path ?? raw.file ?? null, 'invalid_node_path', `node ${id} path`),
    version: optionalStringField(raw.version ?? null, 'invalid_node_version', `node ${id} version`, { allowNumber: true }),
    revision: optionalStringField(raw.revision ?? null, 'invalid_node_revision', `node ${id} revision`, { allowNumber: true }),
    previousRevision: optionalStringField(raw.previousRevision ?? null, 'invalid_node_revision', `node ${id} previousRevision`, { allowNumber: true }),
    owner,
    team,
    testCommands: normalizeStringList(raw.testCommands ?? raw.validationCommands, 'invalid_test_commands', `node ${id} testCommands`),
    unknowns: normalizeUnknowns(raw.unknowns),
    lastValidatedAt: lvMs === null ? null : iso(lvMs),
    stale: staleReasons.length > 0,
    staleReasons,
    metadata: sanitizeMetadata(raw.metadata),
    visibility: { authorized: true, policy: 'authorized_scope_only' },
    inCycle: false,
  };
}

/**
 * Derive confidence rank, unknowns, pinned-revision staleness and validation
 * staleness from an edge base. `lastValidatedAtMs` is an internal numeric form.
 */
function deriveEdge(base, toNode, nowMs, staleAfterMs) {
  const declared = (base.unknowns ?? []).filter((token) => !PROJECT_GRAPH_AUTO_UNKNOWN_TOKENS.includes(token));
  const auto = [];
  if (base.confidence === 'unknown') auto.push('confidence_unknown');
  if (sourceIsUnknown(base.source)) auto.push('source_unknown');
  if (base.pinnedRevision === null) auto.push('pinned_revision_missing');
  if (base.lastValidatedAtMs === null) auto.push('validation_missing');
  const unknowns = [...new Set([...declared, ...auto])].sort(cmpStr);

  const reasons = [];
  for (const reason of validationStaleReasons(base.lastValidatedAtMs, nowMs, staleAfterMs)) reasons.push(reason);
  const targetRevision = toNode.revision ?? null;
  if (targetRevision === null) {
    reasons.push(base.pinnedRevision === null ? 'revision_unpinned' : 'revision_unverifiable');
  } else if (base.pinnedRevision === null) {
    reasons.push('revision_unpinned');
  } else if (base.pinnedRevision !== targetRevision) {
    reasons.push('revision_mismatch');
  }
  const staleReasons = [...new Set(reasons)].sort(cmpStr);

  return {
    id: base.id,
    kind: base.kind,
    from: base.from,
    to: base.to,
    source: base.source,
    confidence: base.confidence,
    confidenceRank: PROJECT_GRAPH_CONFIDENCE_RANK[base.confidence],
    pinnedRevision: base.pinnedRevision,
    unknowns,
    lastValidatedAt: base.lastValidatedAtMs === null ? null : iso(base.lastValidatedAtMs),
    stale: staleReasons.length > 0,
    staleReasons,
    inCycle: false,
  };
}

function normalizeEdge(raw, nodeMap, nowMs, staleAfterMs) {
  const id = requireNonEmptyString(raw.id, 'invalid_edge_id', 'edge id');
  const from = requireNonEmptyString(raw.from, 'invalid_edge_endpoint', `edge ${id} from`);
  const to = requireNonEmptyString(raw.to, 'invalid_edge_endpoint', `edge ${id} to`);
  if (!nodeMap.has(from) || !nodeMap.has(to)) fail('unknown_edge_endpoint', `edge ${id} references a node outside the authorized graph`);
  const kind = edgeKindOf(raw.kind ?? raw.relation ?? 'depends_on');
  if (kind === null) fail('invalid_edge_kind', `edge ${id} has an unsupported kind`);
  const confidence = normalizeConfidence(raw.confidence);
  const pinnedRevision = normalizeRevisionValue(raw.pinnedRevision ?? raw.pinnedToRevision ?? null, 'invalid_pinned_revision', `edge ${id} pinnedRevision`);
  const lastValidatedAtRaw = raw.lastValidatedAt;
  const lvMs = timeMs(lastValidatedAtRaw);
  if (lastValidatedAtRaw !== undefined && lastValidatedAtRaw !== null && !Number.isFinite(lvMs)) {
    fail('invalid_last_validated_at', `edge ${id} lastValidatedAt must be a valid date`);
  }
  return deriveEdge(
    {
      id,
      kind,
      from,
      to,
      source: normalizeSource(raw.source),
      confidence,
      pinnedRevision,
      unknowns: normalizeUnknowns(raw.unknowns),
      lastValidatedAtMs: lvMs,
    },
    nodeMap.get(to),
    nowMs,
    staleAfterMs,
  );
}

/** Deterministic SCC cycles (Kosaraju, iterative). One entry per cyclic SCC. */
function detectCycles(nodes, edges) {
  const ids = nodes.map((node) => node.id).sort(cmpStr);
  const adjacency = new Map(ids.map((id) => [id, []]));
  const reverse = new Map(ids.map((id) => [id, []]));
  for (const edge of edges) {
    if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) continue;
    adjacency.get(edge.from).push(edge.to);
    reverse.get(edge.to).push(edge.from);
  }
  for (const id of ids) {
    adjacency.get(id).sort(cmpStr);
    reverse.get(id).sort(cmpStr);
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
    component.sort(cmpStr);
    components.push(component);
  }

  const found = [];
  for (const component of components) {
    const memberSet = new Set(component);
    const selfLoop = component.length === 1 && edges.some((edge) => edge.from === component[0] && edge.to === component[0]);
    if (component.length > 1 || selfLoop) {
      const edgeIds = edges
        .filter((edge) => memberSet.has(edge.from) && memberSet.has(edge.to))
        .map((edge) => edge.id)
        .sort(cmpStr);
      found.push({ nodeIds: component, edgeIds, selfLoop });
    }
  }
  found.sort((a, b) => cmpStr(a.nodeIds[0], b.nodeIds[0]));
  const cycles = found.map((cycle, index) => ({
    id: `cycle-${index + 1}`,
    nodeIds: cycle.nodeIds,
    edgeIds: cycle.edgeIds,
    length: cycle.nodeIds.length,
    selfLoop: cycle.selfLoop,
  }));
  const cycleNodeIds = [...new Set(cycles.flatMap((cycle) => cycle.nodeIds))].sort(cmpStr);
  const cycleEdgeIds = [...new Set(cycles.flatMap((cycle) => cycle.edgeIds))].sort(cmpStr);
  return { cycles, cycleNodeIds, cycleEdgeIds };
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(cmpStr);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function scopeInfoFromAuth(auth) {
  return {
    authorizedRepositoryIds: auth.authorizedRepoList.filter((id) => !auth.restrictedRepoIds.has(id)).sort(cmpStr),
    authorizedWorkspaceIds: auth.authorizedWorkspaceList.filter((id) => !auth.restrictedWorkspaceIds.has(id)).sort(cmpStr),
    authorizedProjectIds: auth.authorizedProjectList.filter((id) => !auth.restrictedProjectIds.has(id)).sort(cmpStr),
    ownershipGrantsVisibility: false,
    restrictedScopeIdsExposed: false,
  };
}

function finalizeGraph({ nodes, edges, scope, policy: policyObject, staleAfterMs, nowMs, graphRevision, corrections, excluded }) {
  const sortedNodes = [...nodes].sort((a, b) => cmpStr(a.id, b.id));
  const sortedEdges = [...edges].sort((a, b) => cmpStr(a.id, b.id));
  const cycleInfo = detectCycles(sortedNodes, sortedEdges);
  const cycleNodeSet = new Set(cycleInfo.cycleNodeIds);
  const cycleEdgeSet = new Set(cycleInfo.cycleEdgeIds);
  const finalNodes = sortedNodes.map((node) => {
    // Re-evaluate node staleness against this graph's injected clock so a
    // correction timed later than the original build stays internally consistent.
    const nodeReasons = validationStaleReasons(timeMs(node.lastValidatedAt), nowMs, staleAfterMs).sort(cmpStr);
    return {
      ...node,
      stale: nodeReasons.length > 0,
      staleReasons: nodeReasons,
      inCycle: cycleNodeSet.has(node.id),
    };
  });
  const finalEdges = sortedEdges.map((edge) => ({ ...edge, inCycle: cycleEdgeSet.has(edge.id) }));

  const staleEdgeIds = finalEdges.filter((edge) => edge.stale).map((edge) => edge.id);
  const staleNodeIds = finalNodes.filter((node) => node.stale).map((node) => node.id);

  const nodesByKind = zeroCounts(PROJECT_GRAPH_NODE_KINDS);
  for (const node of finalNodes) nodesByKind[node.kind] += 1;
  const edgesByKind = zeroCounts(PROJECT_GRAPH_EDGE_KINDS);
  const confidence = zeroCounts(PROJECT_GRAPH_CONFIDENCE_LEVELS);
  const unknownConfidenceEdgeIds = [];
  for (const edge of finalEdges) {
    edgesByKind[edge.kind] += 1;
    confidence[edge.confidence] += 1;
    if (edge.confidence === 'unknown') unknownConfidenceEdgeIds.push(edge.id);
  }

  const ownerMap = new Map();
  const unownedNodeIds = [];
  for (const node of finalNodes) {
    if (node.owner === null) {
      unownedNodeIds.push(node.id);
    } else {
      if (!ownerMap.has(node.owner)) ownerMap.set(node.owner, []);
      ownerMap.get(node.owner).push(node.id);
    }
  }
  const byOwner = [...ownerMap.keys()].sort(cmpStr).map((owner) => ({
    owner,
    nodeIds: [...ownerMap.get(owner)].sort(cmpStr),
  }));

  const visibility = {
    policy: 'authorized_scope_only',
    ownershipGrantsVisibility: false,
    restrictedScopePrecedence: true,
    visibleNodeCount: finalNodes.length,
  };

  const summary = {
    nodeCount: finalNodes.length,
    edgeCount: finalEdges.length,
    nodesByKind,
    edgesByKind,
    confidence,
    unknownConfidenceEdgeCount: unknownConfidenceEdgeIds.length,
    unknownConfidenceEdgeIds: unknownConfidenceEdgeIds.sort(cmpStr),
    staleEdgeCount: staleEdgeIds.length,
    staleNodeCount: staleNodeIds.length,
    cycleCount: cycleInfo.cycles.length,
    cyclicNodeCount: cycleInfo.cycleNodeIds.length,
    ownedNodeCount: finalNodes.length - unownedNodeIds.length,
    unownedNodeCount: unownedNodeIds.length,
    opaqueExcludedNodeCount: excluded.nodeCount,
    opaqueExcludedEdgeCount: excluded.edgeCount,
  };

  const graph = {
    schema: PROJECT_DEPENDENCY_GRAPH_SCHEMA,
    version: PROJECT_DEPENDENCY_GRAPH_VERSION,
    graphRevision,
    generatedAt: iso(nowMs),
    visibility,
    scope,
    policy: { staleAfterDays: policyObject.staleAfterDays },
    nodes: finalNodes,
    edges: finalEdges,
    cycles: cycleInfo.cycles,
    staleness: {
      evaluatedAt: iso(nowMs),
      staleAfterDays: policyObject.staleAfterDays,
      staleEdgeIds,
      staleNodeIds,
      staleEdgeCount: staleEdgeIds.length,
      staleNodeCount: staleNodeIds.length,
    },
    ownership: {
      policy: 'metadata_only_separate_from_visibility',
      byOwner,
      unownedNodeIds,
    },
    summary,
    corrections,
  };
  graph.digest = sha256(canonicalJson(graph));
  return deepFreeze(graph);
}

/**
 * Build a frozen, deterministic, authorized project dependency graph.
 *
 * @param {object} input `{ scope, nodes, edges }`
 *   scope: `{ authorizedRepoIds, authorizedWorkspaceIds?, authorizedProjectIds?,
 *             restrictedRepoIds?, restrictedWorkspaceIds?, restrictedProjectIds? }`
 *   nodes: authorized-only candidates; unauthorized records are dropped.
 *   edges: candidates; an edge is kept only when both endpoints are visible.
 * @param {object} options `{ now | clock, staleAfterDays?, policy?: { staleAfterDays } }`
 * @returns deeply frozen graph DTO (`shall.projectDependencyGraph.v1`)
 */
export function buildProjectDependencyGraph(input, options = {}) {
  if (!isRecord(input)) fail('invalid_input', 'input must be an object');
  if (!isRecord(options)) fail('invalid_options', 'options must be an object');
  const auth = normalizeScope(input.scope);
  const nowMs = resolveNow(options);
  const policy = resolvePolicy(options);
  const rawNodes = input.nodes === undefined || input.nodes === null ? [] : input.nodes;
  const rawEdges = input.edges === undefined || input.edges === null ? [] : input.edges;
  if (!Array.isArray(rawNodes)) fail('invalid_input', 'input.nodes must be an array');
  if (!Array.isArray(rawEdges)) fail('invalid_input', 'input.edges must be an array');

  let excludedNodeCount = 0;
  let excludedEdgeCount = 0;

  const nodes = [];
  const nodeMap = new Map();
  for (const raw of rawNodes) {
    if (!isAuthorizedRecord(raw, auth)) {
      excludedNodeCount += 1;
      continue;
    }
    const node = normalizeNode(raw, nowMs, policy.staleAfterMs);
    if (nodeMap.has(node.id)) fail('duplicate_node_id', `duplicate node id: ${node.id}`);
    nodeMap.set(node.id, node);
    nodes.push(node);
  }

  const edges = [];
  const edgeIds = new Set();
  for (const raw of rawEdges) {
    if (!isAuthorizedEdge(raw, nodeMap, auth)) {
      excludedEdgeCount += 1;
      continue;
    }
    const edge = normalizeEdge(raw, nodeMap, nowMs, policy.staleAfterMs);
    if (edgeIds.has(edge.id)) fail('duplicate_edge_id', `duplicate edge id: ${edge.id}`);
    edgeIds.add(edge.id);
    edges.push(edge);
  }

  return finalizeGraph({
    nodes,
    edges,
    scope: scopeInfoFromAuth(auth),
    policy,
    staleAfterMs: policy.staleAfterMs,
    nowMs,
    graphRevision: 1,
    corrections: [],
    excluded: { nodeCount: excludedNodeCount, edgeCount: excludedEdgeCount },
  });
}

/** Recompute the canonical SHA-256 digest of a graph (the `digest` field is excluded). */
export function digestProjectDependencyGraph(graph) {
  if (!isRecord(graph) || graph.schema !== PROJECT_DEPENDENCY_GRAPH_SCHEMA) {
    fail('invalid_graph', 'graph must be a project dependency graph DTO');
  }
  const { digest: _digest, ...rest } = graph;
  return sha256(canonicalJson(rest));
}

function assertGraph(graph) {
  if (!isRecord(graph) || graph.schema !== PROJECT_DEPENDENCY_GRAPH_SCHEMA || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    fail('invalid_graph', 'graph must be a project dependency graph DTO');
  }
  if (typeof graph.digest === 'string' && digestProjectDependencyGraph(graph) !== graph.digest) {
    fail('graph_digest_mismatch', 'graph digest does not match its contents');
  }
}

function normalizeChangeItems(change) {
  const list = Array.isArray(change.changes) && change.changes.length > 0
    ? change.changes
    : [{ kind: change.kind ?? change.change ?? change.type, symbol: change.symbol ?? change.field ?? change.endpoint }];
  const items = [];
  for (const raw of list) {
    let kindRaw;
    let symbolRaw;
    if (typeof raw === 'string') {
      kindRaw = raw;
      symbolRaw = null;
    } else if (isRecord(raw)) {
      kindRaw = raw.kind ?? raw.change ?? raw.type;
      symbolRaw = raw.symbol ?? raw.field ?? raw.endpoint ?? null;
    } else {
      fail('invalid_change', 'each change item must be a string or object');
    }
    if (typeof kindRaw !== 'string' || kindRaw.trim() === '') fail('invalid_change', 'change kind must be a non-empty string');
    const kind = kindRaw.trim().toLowerCase().replace(/[-\s]+/g, '_');
    let symbol = null;
    if (symbolRaw !== null && symbolRaw !== undefined) symbol = requireNonEmptyString(symbolRaw, 'invalid_change', 'change symbol');
    items.push({ kind, symbol });
  }
  return items;
}

function classifyChangeKind(kind) {
  if (PROJECT_GRAPH_BREAKING_CHANGE_KINDS.includes(kind)) return 'breaking';
  if (PROJECT_GRAPH_COMPATIBLE_CHANGE_KINDS.includes(kind)) return 'compatible';
  return 'unknown';
}

function rankToConfidence(rank) {
  return PROJECT_GRAPH_CONFIDENCE_LEVELS.find((level) => PROJECT_GRAPH_CONFIDENCE_RANK[level] === rank) ?? 'unknown';
}

/**
 * Reverse reachability from the API node through dependency edges. Only nodes
 * and edges already in the authorized graph can contribute. Paths are
 * `[consumer, ..., api]`; depth 1 means a direct consumer; confidence is the
 * weakest edge confidence along the path (unknown is never upgraded).
 */
function collectAffectedConsumers(graph, apiNodeId) {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const edgeById = new Map(graph.edges.map((edge) => [edge.id, edge]));
  const incoming = new Map(graph.nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) {
    if (incoming.has(edge.to)) incoming.get(edge.to).push(edge);
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => cmpStr(a.from, b.from) || cmpStr(a.id, b.id));
  }

  const discovered = new Map([[apiNodeId, { nodeId: apiNodeId, depth: 0, path: [apiNodeId], edgeIds: [] }]]);
  const queue = [apiNodeId];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const currentInfo = discovered.get(current);
    for (const edge of incoming.get(current) ?? []) {
      if (discovered.has(edge.from)) continue;
      discovered.set(edge.from, {
        nodeId: edge.from,
        depth: currentInfo.depth + 1,
        path: [edge.from, ...currentInfo.path],
        edgeIds: [edge.id, ...currentInfo.edgeIds],
      });
      queue.push(edge.from);
    }
  }

  const consumers = [];
  for (const [nodeId, record] of discovered) {
    if (nodeId === apiNodeId) continue;
    const node = nodeById.get(nodeId);
    if (!node) continue;
    let worstRank = Infinity;
    for (const edgeId of record.edgeIds) {
      const edge = edgeById.get(edgeId);
      if (edge && edge.confidenceRank < worstRank) worstRank = edge.confidenceRank;
    }
    consumers.push({
      nodeId,
      kind: node.kind,
      name: node.name,
      repoId: node.repoId ?? null,
      direct: record.depth === 1,
      depth: record.depth,
      path: record.path,
      viaEdgeIds: record.edgeIds,
      confidence: Number.isFinite(worstRank) ? rankToConfidence(worstRank) : 'unknown',
    });
  }
  consumers.sort((a, b) => a.depth - b.depth || cmpStr(a.nodeId, b.nodeId));
  return { consumers, depthById: new Map([...discovered].map(([id, record]) => [id, record.depth])) };
}

/**
 * Deterministic dependency-first topological order over the affected subgraph
 * (API provider first, then consumers by depth). Ties break by node id.
 * Returns `complete:false` when a cycle prevents a safe sequential order.
 */
function computeReleaseOrder(subNodeIds, graphEdges, depthById) {
  const ids = [...subNodeIds].sort(cmpStr);
  const idSet = new Set(ids);
  const indegree = new Map(ids.map((id) => [id, 0]));
  const dependents = new Map(ids.map((id) => [id, []]));
  for (const edge of graphEdges) {
    if (!idSet.has(edge.from) || !idSet.has(edge.to)) continue;
    // `from` depends on `to`: the dependency (`to`) must be released first.
    indegree.set(edge.from, indegree.get(edge.from) + 1);
    dependents.get(edge.to).push(edge.from);
  }
  for (const list of dependents.values()) list.sort(cmpStr);
  const priority = (a, b) => (depthById.get(a) ?? 0) - (depthById.get(b) ?? 0) || cmpStr(a, b);
  const ready = ids.filter((id) => indegree.get(id) === 0).sort(priority);
  const order = [];
  while (ready.length > 0) {
    const id = ready.shift();
    order.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      indegree.set(dependent, indegree.get(dependent) - 1);
      if (indegree.get(dependent) === 0) {
        let position = ready.findIndex((candidate) => priority(candidate, dependent) > 0);
        if (position === -1) position = ready.length;
        ready.splice(position, 0, dependent);
      }
    }
  }
  const placed = new Set(order);
  const remaining = ids.filter((id) => !placed.has(id)).sort(cmpStr);
  return { order, complete: order.length === ids.length, remaining };
}

/**
 * Assess a synthetic/supplied contract change against one authorized API node.
 * Nothing is executed, merged, released or rolled back; the result is a frozen
 * recommendation DTO (`shall.projectDependencyGraph.changeImpact.v1`).
 *
 * Breaking or unknown compatibility blocks merge. Compatible changes are
 * allowed. Affected consumers are the authorized reverse-reachable dependents
 * of the API node, with direct/transitive depth, path and weakest confidence.
 */
export function assessProjectDependencyGraphChange(graph, change, options = {}) {
  assertGraph(graph);
  if (!isRecord(change)) fail('invalid_change', 'change must be an object');
  const apiNodeId = requireNonEmptyString(change.apiNodeId ?? change.apiId ?? change.nodeId, 'invalid_change', 'apiNodeId');
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const apiNode = nodeById.get(apiNodeId);
  if (!apiNode) fail('unknown_api_node', 'the API node is not present in the authorized graph');
  const nowMs = resolveNow(options);

  const items = normalizeChangeItems(change);
  let derivedCompatibility = 'compatible';
  for (const item of items) {
    const classified = classifyChangeKind(item.kind);
    if (classified === 'breaking') derivedCompatibility = 'breaking';
    else if (classified === 'unknown' && derivedCompatibility !== 'breaking') derivedCompatibility = 'unknown';
  }
  let compatibility = derivedCompatibility;
  let compatibilitySource = 'derived';
  if (change.compatibility !== undefined && change.compatibility !== null) {
    if (typeof change.compatibility !== 'string') fail('invalid_change_compatibility', 'compatibility must be a string');
    const explicit = change.compatibility.trim().toLowerCase();
    if (!PROJECT_GRAPH_CHANGE_COMPATIBILITIES.includes(explicit)) {
      fail('invalid_change_compatibility', `compatibility must be one of: ${PROJECT_GRAPH_CHANGE_COMPATIBILITIES.join(', ')}`);
    }
    if (derivedCompatibility === 'breaking' && explicit === 'compatible') {
      // Never let a declared "compatible" downgrade a known breaking change kind.
      compatibility = 'breaking';
      compatibilitySource = 'derived_conservative';
    } else {
      compatibility = explicit;
      compatibilitySource = 'declared';
    }
  }

  const { consumers, depthById } = collectAffectedConsumers(graph, apiNodeId);
  const consumerIds = consumers.map((consumer) => consumer.nodeId);
  const affectedRepos = [...new Set(consumers.map((consumer) => consumer.repoId).filter((id) => id !== null))].sort(cmpStr);
  const subNodeIds = [apiNodeId, ...consumerIds];
  const releaseOrder = computeReleaseOrder(subNodeIds, graph.edges, depthById);
  const consumerUpdateOrder = releaseOrder.order.filter((id) => id !== apiNodeId);
  const affectedNodeSet = new Set(subNodeIds);
  const cycleNodeIdsInImpact = [...new Set(
    graph.cycles.flatMap((cycle) => cycle.nodeIds).filter((id) => affectedNodeSet.has(id)),
  )].sort(cmpStr);

  const changeKinds = [...new Set(items.map((item) => item.kind))].sort(cmpStr);
  const symbols = [...new Set(items.map((item) => item.symbol).filter((symbol) => symbol !== null))].sort(cmpStr);
  const changeSummary = change.summary === undefined || change.summary === null
    ? null
    : requireNonEmptyString(change.summary, 'invalid_change', 'summary');

  const blocked = compatibility !== 'compatible';
  const mergeReasons = [];
  if (compatibility === 'breaking') mergeReasons.push('breaking_contract_change');
  if (compatibility === 'unknown') mergeReasons.push('unknown_contract_compatibility_requires_owner_review');
  if (compatibility === 'compatible') mergeReasons.push('compatible_contract_change');
  if (blocked && consumers.length > 0) mergeReasons.push('affected_authorized_consumers');

  const consumerTests = consumers.map((consumer) => ({
    consumerId: consumer.nodeId,
    repoId: consumer.repoId,
    name: consumer.name,
    required: true,
    confidence: consumer.confidence,
    commands: [...(nodeById.get(consumer.nodeId)?.testCommands ?? [])],
  }));

  const phases = [];
  if (compatibility === 'breaking') {
    phases.push({ phase: 1, action: 'publish_new_contract_keep_previous_available', nodeIds: [apiNodeId] });
    if (consumerUpdateOrder.length > 0) {
      phases.push({ phase: 2, action: 'migrate_consumers_in_dependency_order', nodeIds: [...consumerUpdateOrder] });
      phases.push({ phase: 3, action: 'run_consumer_contract_tests', nodeIds: [...consumerUpdateOrder] });
    }
    phases.push({
      phase: phases.length + 1,
      action: 'remove_previous_contract_after_all_consumers_validated',
      nodeIds: [apiNodeId],
    });
  } else if (compatibility === 'compatible') {
    phases.push({ phase: 1, action: 'release_additive_contract', nodeIds: [apiNodeId] });
    if (consumerUpdateOrder.length > 0) {
      phases.push({ phase: phases.length + 1, action: 'adopt_compatible_contract', nodeIds: [...consumerUpdateOrder] });
      phases.push({ phase: phases.length + 1, action: 'run_consumer_contract_tests', nodeIds: [...consumerUpdateOrder] });
    }
  } else {
    phases.push({ phase: 1, action: 'hold_merge_and_classify_contract_change', nodeIds: [apiNodeId] });
  }
  if (!releaseOrder.complete) {
    phases.push({
      phase: phases.length + 1,
      action: 'break_cycle_or_use_owner_approved_atomic_release',
      nodeIds: [...releaseOrder.remaining],
    });
  }

  const previousRevision = normalizeRevisionValue(
    change.previousRevision ?? change.priorRevision ?? apiNode.previousRevision ?? null,
    'invalid_change',
    'previousRevision',
  );
  const pathEdgeIds = [...new Set(consumers.flatMap((consumer) => consumer.viaEdgeIds))].sort(cmpStr);
  const edgeById = new Map(graph.edges.map((edge) => [edge.id, edge]));
  const unpinnedPathEdges = pathEdgeIds.filter((edgeId) => edgeById.get(edgeId)?.pinnedRevision === null);

  const rollbackBlockers = [];
  if (compatibility === 'unknown') rollbackBlockers.push('unknown_compatibility_requires_review');
  if (previousRevision === null) rollbackBlockers.push('missing_previous_revision');
  if (!releaseOrder.complete) rollbackBlockers.push('cycle_in_affected_subgraph');
  if (unpinnedPathEdges.length > 0) rollbackBlockers.push('unpinned_edges_on_affected_paths');
  const safeRollback = rollbackBlockers.length === 0;

  const rollbackConsumerOrder = [...consumers]
    .sort((a, b) => b.depth - a.depth || cmpStr(a.nodeId, b.nodeId))
    .map((consumer) => consumer.nodeId);
  const rollbackSteps = [];
  let stepOrder = 1;
  rollbackSteps.push({
    order: stepOrder++,
    action: 'restore_provider_revision',
    nodeId: apiNodeId,
    revision: previousRevision,
    description: 'Restore the provider contract to the pinned prior revision before any consumer reverts.',
  });
  rollbackSteps.push({
    order: stepOrder++,
    action: 'rerun_consumer_contract_tests',
    nodeIds: [...consumerIds].sort(cmpStr),
    description: 'Re-run consumer contract tests against the restored provider revision.',
  });
  for (const consumerId of rollbackConsumerOrder) {
    rollbackSteps.push({
      order: stepOrder++,
      action: 'restore_consumer_revision',
      nodeId: consumerId,
      description: 'Restore the consumer pin after its contract tests pass against the restored provider revision.',
    });
  }
  rollbackSteps.push({
    order: stepOrder++,
    action: 'revalidate_graph',
    nodeIds: [...subNodeIds].sort(cmpStr),
    description: 'Re-validate edge provenance, pinned revisions and staleness before releasing the rollback.',
  });

  const assessed = {
    schema: PROJECT_DEPENDENCY_GRAPH_CHANGE_SCHEMA,
    version: PROJECT_DEPENDENCY_GRAPH_VERSION,
    evaluatedAt: iso(nowMs),
    apiNodeId,
    api: {
      id: apiNode.id,
      name: apiNode.name,
      kind: apiNode.kind,
      repoId: apiNode.repoId ?? null,
      revision: apiNode.revision ?? null,
    },
    change: {
      kinds: changeKinds,
      symbols,
      summary: changeSummary,
    },
    compatibility,
    compatibilitySource,
    derivedCompatibility,
    affectedConsumers: consumers,
    affectedConsumerCount: consumers.length,
    affectedRepos,
    mergeGate: {
      decision: blocked ? 'blocked' : 'allowed',
      blocked,
      blocksIncompatibleMerge: blocked,
      compatibility,
      affectedConsumerCount: consumers.length,
      requiresConsumerTests: consumers.length > 0,
      requiresCoordinatedRelease: consumers.length > 0,
      reasons: mergeReasons,
    },
    recommendations: {
      consumerTests,
      providerContractTests: {
        nodeId: apiNodeId,
        required: true,
        commands: [...apiNode.testCommands],
      },
      coordinatedRelease: {
        required: consumers.length > 0,
        strategy: compatibility === 'breaking'
          ? 'migrate_consumers_before_removing_previous_contract'
          : compatibility === 'compatible'
            ? 'producer_first_additive_release'
            : 'hold_for_owner_review',
        acyclic: releaseOrder.complete,
        order: releaseOrder.order,
        unresolvedNodeIds: releaseOrder.remaining,
        cycleNodeIds: cycleNodeIdsInImpact,
        phases,
      },
      rollback: {
        recommended: safeRollback && consumers.length > 0,
        safe: safeRollback,
        automatic: false,
        requiresOwnerApproval: true,
        requiresConsumerTests: true,
        strategy: 'restore_provider_first_then_revert_consumers_deepest_first',
        previousRevision,
        blockers: rollbackBlockers.sort(cmpStr),
        unpinnedEdgeIds: unpinnedPathEdges,
        pathEdgeIds,
        sequenceNodeIds: [apiNodeId, ...rollbackConsumerOrder],
        steps: rollbackSteps,
      },
    },
    automatic: false,
    executesActions: false,
    graph: {
      schema: graph.schema,
      graphRevision: graph.graphRevision,
      digest: graph.digest ?? null,
    },
  };
  return deepFreeze(assessed);
}

/**
 * Substring search across nodes of an authorized graph only. Hidden/restricted
 * records were dropped at build time, so no title, path, owner or identifier of
 * a non-authorized project can be returned here.
 */
export function searchProjectDependencyGraph(graph, query, options = {}) {
  assertGraph(graph);
  if (typeof query !== 'string') fail('invalid_query', 'query must be a string');
  if (!isRecord(options)) fail('invalid_options', 'options must be an object');
  const allowedFields = ['id', 'name', 'path', 'kind', 'repoId', 'workspaceId', 'projectId', 'owner', 'team', 'version'];
  let fields = ['id', 'name', 'path', 'kind', 'owner', 'team'];
  if (options.fields !== undefined) {
    if (!Array.isArray(options.fields) || options.fields.length === 0) fail('invalid_search_fields', 'fields must be a non-empty array');
    for (const field of options.fields) {
      if (!allowedFields.includes(field)) fail('invalid_search_fields', `unsupported search field: ${field}`);
    }
    fields = [...new Set(options.fields)];
  }
  let limit = 50;
  if (options.limit !== undefined) {
    if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500) {
      fail('invalid_search_limit', 'limit must be an integer between 1 and 500');
    }
    limit = options.limit;
  }
  const needle = query.trim().toLowerCase();
  if (needle === '') return deepFreeze([]);

  const matches = [];
  for (const node of graph.nodes) {
    let hit = false;
    for (const field of fields) {
      const value = node[field];
      if (typeof value === 'string' && value.toLowerCase().includes(needle)) {
        hit = true;
        break;
      }
    }
    if (hit) {
      matches.push({
        id: node.id,
        kind: node.kind,
        name: node.name,
        path: node.path ?? null,
        repoId: node.repoId ?? null,
        owner: node.owner ?? null,
        team: node.team ?? null,
        version: node.version ?? null,
      });
    }
  }
  matches.sort((a, b) => cmpStr(a.id, b.id));
  return deepFreeze(matches.slice(0, limit));
}

/**
 * Apply an owner correction to one edge, returning a NEW frozen graph revision.
 * The input graph is untouched. Allowed patch fields: confidence, source,
 * pinnedRevision, lastValidatedAt, unknowns (ownership/visibility are not
 * editable here). The derived staleness, cycles, summary and digest are
 * recomputed and the correction is appended to `corrections`.
 */
export function correctProjectDependencyGraphEdge(graph, correction, options = {}) {
  assertGraph(graph);
  if (!isRecord(correction)) fail('invalid_correction', 'correction must be an object');
  const edgeId = requireNonEmptyString(correction.edgeId ?? correction.edge, 'invalid_correction', 'edgeId');
  const reason = requireNonEmptyString(correction.reason, 'invalid_correction', 'reason');
  const actor = correction.actor === undefined || correction.actor === null
    ? null
    : requireNonEmptyString(correction.actor, 'invalid_correction', 'actor');
  const rawPatch = correction.patch ?? correction.changes;
  if (!isRecord(rawPatch)) fail('invalid_correction', 'patch must be an object');
  const patchKeys = Object.keys(rawPatch);
  if (patchKeys.length === 0) fail('empty_correction', 'patch must change at least one field');
  for (const key of patchKeys) {
    if (!PROJECT_GRAPH_EDGE_CORRECTION_FIELDS.includes(key)) {
      fail('correction_field_not_allowed', `correction field is not editable: ${key}`);
    }
  }
  const nowMs = resolveNow(options);
  const staleAfterDays = normalizeStaleAfterDays(graph.policy?.staleAfterDays);
  const staleAfterMs = staleAfterDays * DAY_MS;
  const edgeIndex = graph.edges.findIndex((edge) => edge.id === edgeId);
  if (edgeIndex < 0) fail('unknown_edge', 'edge is not present in the authorized graph');
  const existing = graph.edges[edgeIndex];
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const toNode = nodeById.get(existing.to);
  if (!toNode) fail('invalid_graph', 'edge endpoint is missing from graph');

  let confidence = existing.confidence;
  let source = existing.source;
  let pinnedRevision = existing.pinnedRevision;
  let lastValidatedAtMs = timeMs(existing.lastValidatedAt);
  let declaredUnknowns = [...existing.unknowns];
  const descriptorPatch = {};

  if (hasOwn(rawPatch, 'confidence')) {
    confidence = normalizeConfidence(rawPatch.confidence);
    descriptorPatch.confidence = confidence;
  }
  if (hasOwn(rawPatch, 'source')) {
    source = normalizeSource(rawPatch.source);
    descriptorPatch.source = source;
  }
  if (hasOwn(rawPatch, 'pinnedRevision')) {
    pinnedRevision = normalizeRevisionValue(rawPatch.pinnedRevision, 'invalid_pinned_revision', 'pinnedRevision');
    descriptorPatch.pinnedRevision = pinnedRevision;
  }
  if (hasOwn(rawPatch, 'lastValidatedAt')) {
    if (rawPatch.lastValidatedAt === null || rawPatch.lastValidatedAt === undefined) {
      lastValidatedAtMs = null;
    } else {
      lastValidatedAtMs = timeMs(rawPatch.lastValidatedAt);
      if (!Number.isFinite(lastValidatedAtMs)) fail('invalid_last_validated_at', 'lastValidatedAt must be a valid date');
    }
    descriptorPatch.lastValidatedAt = lastValidatedAtMs === null ? null : iso(lastValidatedAtMs);
  }
  if (hasOwn(rawPatch, 'unknowns')) {
    declaredUnknowns = normalizeUnknowns(rawPatch.unknowns);
    descriptorPatch.unknowns = [...declaredUnknowns];
  }

  const rebuilt = deriveEdge(
    {
      id: existing.id,
      kind: existing.kind,
      from: existing.from,
      to: existing.to,
      source,
      confidence,
      pinnedRevision,
      unknowns: declaredUnknowns,
      lastValidatedAtMs,
    },
    toNode,
    nowMs,
    staleAfterMs,
  );

  const newEdges = graph.edges.map((edge, index) => (index === edgeIndex ? rebuilt : edge));
  const corrections = [
    ...graph.corrections,
    {
      sequence: graph.corrections.length + 1,
      edgeId,
      reason,
      actor,
      correctedAt: iso(nowMs),
      patch: descriptorPatch,
    },
  ];
  const scope = {
    authorizedRepositoryIds: [...graph.scope.authorizedRepositoryIds],
    authorizedWorkspaceIds: [...graph.scope.authorizedWorkspaceIds],
    authorizedProjectIds: [...graph.scope.authorizedProjectIds],
    ownershipGrantsVisibility: false,
    restrictedScopeIdsExposed: false,
  };
  return finalizeGraph({
    nodes: graph.nodes,
    edges: newEdges,
    scope,
    policy: { staleAfterDays },
    staleAfterMs,
    nowMs,
    graphRevision: (Number.isInteger(graph.graphRevision) ? graph.graphRevision : 1) + 1,
    corrections,
    excluded: {
      nodeCount: graph.summary?.opaqueExcludedNodeCount ?? 0,
      edgeCount: graph.summary?.opaqueExcludedEdgeCount ?? 0,
    },
  });
}

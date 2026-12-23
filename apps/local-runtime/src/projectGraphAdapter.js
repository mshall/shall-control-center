// V7.1 P1-08 — read-only SQLite + authorized manifest observations -> projectDependencyGraph.
//
// The pure deterministic graph core (packages/shall-product/src/projectDependencyGraph.js)
// consumes caller-supplied node/edge records and an injected clock. This adapter
// joins what the local runtime actually persists about projects, workspaces and
// repositories with package.json / contract observations the caller supplies per
// project, maps the allowed fields into the core input, and optionally builds
// the graph and assesses a contract change.
//
// What is read from SQLite (SELECT only, real 67-migration schema):
//   - projects:      id, workspace_id, name
//   - workspaces:    id, name
//   - repositories:  id, project_id, provider, owner, name, default_branch
//
// Deliberately never selected: project description/domain/product_name/repo_url/
// repo_path, repository url/local_path, prompt text, secrets. The runtime
// persists no dependency, package.json or contract metadata at all (there is no
// such table after migration 0067), so package and contract evidence exists only
// when the caller supplies it per project. Missing evidence is never invented.
//
// Hard boundaries:
//   - read-only: the loader only prepares SELECT statements and expects a
//     readOnly connection; the convenience entry points open
//     `new DatabaseSync(dbPath, { readOnly: true })`. Nothing is inserted,
//     updated, deleted, persisted or sent over the network. No runtime mutator
//     or HTTP route is imported or called.
//   - authorization before content: scope ids are resolved from ID-only tuples
//     first; content columns and caller-supplied observation objects are read
//     only for the effective authorized project set. Restricted ids always win
//     and unauthorized observations are dropped without inspecting any field
//     beyond the project key. Unauthorized DB rows survive only as opaque
//     aggregate counts.
//   - edges only from observed data: `depends_on` edges come only from the four
//     package.json dependency sections; `consumes_api` / `consumes_event` /
//     `uses_schema` edges come only from caller-observed contract consumption.
//     There are no structural edges, no inferred edges, no cycle/impact
//     manufacture from names. A missing manifest produces a project-node
//     unknown token and zero edges.
//   - honest staleness/confidence: adapter-created edges are `declared` only
//     and never `pinned`/`inferred`. `pinnedRevision` is set only from an
//     observed contract consumption revision; package.json ranges alone are not
//     pins. `lastValidatedAt` is only the caller-supplied observation time
//     (never DB created_at and never an ambient clock). Missing dates stay null.
//     The core computes staleness from options.now/options.clock.
//   - content-free output + redaction: only allowlisted identifiers, redacted
//     and bounded labels, validated npm names/versions, boolean-free counters and
//     fixed provenance tokens are copied. Raw package.json bodies, scripts, env,
//     descriptions, URLs, local paths and arbitrary observation fields are not
//     copied. Every label passes through redactSecrets().
//   - the returned objects are deeply frozen and the sources/observations inputs
//     are never mutated.
//
// Directive anchors:
//   docs/implementation/workstreams/v71-p108-project-graph.md
//   docs/implementation/workstreams/v71-p108-project-graph-adapter.md
//   docs/implementation/workstreams/v71-p108-project-health-adapter.md
//   packages/shall-product/src/projectDependencyGraph.js
//   packages/shall-product/src/projectHealth.js (redactSecrets)
//   packages/shall-product/src/onboardingDiscovery.js (npm name/version safety
//   conventions mirrored from its package.json normalizer)
//   packages/shall-store/migrations/0001_init.sql (projects/workspaces/repositories)
//   packages/shall-store/migrations/0007_project_repo.sql (projects.repo_url/repo_path)
//
// Import:
//   import { loadProjectGraphSources } from './apps/local-runtime/src/projectGraphAdapter.js';

import { DatabaseSync } from 'node:sqlite';
import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  buildProjectDependencyGraph,
  assessProjectDependencyGraphChange,
  digestProjectDependencyGraph,
} from '../../../packages/shall-product/src/projectDependencyGraph.js';
import { redactSecrets } from '../../../packages/shall-product/src/projectHealth.js';

export const PROJECT_GRAPH_ADAPTER_SCHEMA = 'shall.projectGraphAdapter.v1';
export const PROJECT_GRAPH_ADAPTER_VERSION = 1;
export const PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA = 'shall.projectGraphAdapter.sources.v1';
export const PROJECT_GRAPH_ADAPTER_INPUT_SCHEMA = 'shall.projectGraphAdapter.input.v1';
export const PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA = 'shall.projectGraphAdapter.provenance.v1';
export const PROJECT_GRAPH_ADAPTER_CHANGE_SCHEMA = 'shall.projectGraphAdapter.change.v1';

/** Fixed aggregate/counter vocabulary returned by the mapper. */
export const PROJECT_GRAPH_ADAPTER_SECTIONS = Object.freeze([
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
]);

/** Project-node unknown tokens derived from what was actually supplied. */
export const PROJECT_GRAPH_ADAPTER_UNKNOWNS = Object.freeze({
  manifestMissing: 'package_manifest_missing',
  manifestInvalid: 'package_manifest_invalid',
  packageNameMissing: 'package_name_missing',
  devDependency: 'dev_dependency',
  peerDependency: 'peer_dependency',
  optionalDependency: 'optional_dependency',
  externalPackage: 'external_package',
  ambiguousPackageName: 'ambiguous_package_name',
});

/**
 * Constant honesty limits returned with every bundle. Kept frozen and stable so
 * downstream consumers can display exactly what the adapter did not observe.
 */
export const PROJECT_GRAPH_ADAPTER_LIMITATIONS = Object.freeze([
  'Package and contract evidence is caller-supplied per project. The adapter does not read the filesystem, inspect repositories, fetch registries or parse lockfiles, and it cannot verify that the caller was authorized to read the supplied manifests.',
  'The runtime persists no package.json, dependency or contract metadata after the real 67 migrations. Only projects, workspaces and repositories are loaded from SQLite; package/contract edges exist only where the caller supplied observations.',
  'Only package.json name, version and dependency names/sections are used. Declared version ranges are not copied into the graph, lockfile-resolved versions are unavailable, and package dependency edges therefore leave pinnedRevision null (revision staleness is reported, never guessed).',
  'Adapter-created edges use confidence declared only. They are never pinned or inferred. A missing or invalid manifest yields an explicit project-node unknown token and no package edges; unsupported contract kinds or unresolved contract references are counted and omitted, never invented.',
  'lastValidatedAt is only a caller-supplied observation timestamp. The adapter never reads the wall clock or uses DB created_at as a validation date. Missing/invalid timestamps stay null. Staleness is computed by the core from the injected options.now/options.clock; omitting both throws missing_clock.',
  'No test commands are copied from package.json scripts or observations, so impact consumer test descriptors carry empty command arrays. The adapter never executes tests; the impact DTO is a descriptor only.',
  'Workspace and repository structural nodes have no persisted validation timestamp and are therefore stale (never_validated) under the core rule. Project, manifest, package and contract nodes are fresh only when a caller observation time is supplied and within the policy window.',
  'Contract observations are caller-supplied and limited to api_spec, event and schema kinds. Contract ownership comes from the declaring authorized project; a consumption reference to an undeclared or unauthorized contract creates no edge and is counted opaquely.',
  'Authorization is resolved from caller-supplied scope ids against ID-only project/workspace/repository tuples; restricted ids always win and unauthorized observations are skipped before their content is read. Unauthorized database rows are represented only by opaque aggregate counts.',
  'Only redacted, bounded labels and validated identifiers are copied into the graph. Project descriptions, repository URLs/local paths, raw package.json bodies, scripts, environment values, arbitrary observation fields, secrets and other free text are never selected or copied.',
  'SQLite access is SELECT-only and expected to use a read-only connection. The adapter never writes, persists, mutates or emits audit rows; a WAL-mode database read may still require SQLite sidecar files, which the adapter does not create itself.',
  'The graph, change-impact result and rollback plan are read-only descriptors (automatic:false, executesActions:false). Nothing is executed, merged, released or rolled back, and no authorization is granted.',
  'Nothing is wired into app.js, HTTP routes, UI, index exports, schedulers or the integration queue. This is an isolated adapter module only.',
]);

const MAX_ID_LABEL = 160;
const MAX_VERSION_LABEL = 80;
const MAX_MANIFEST_CHARS = 1_000_000;

const DEFAULT_OMITTED = Object.freeze({
  dependencyEntries: 0,
  dependencyNames: 0,
  packageVersions: 0,
  contracts: 0,
  consumptions: 0,
  selfDependencies: 0,
  duplicateDependencyDeclarations: 0,
  unresolvedConsumptions: 0,
  conflictingConsumptions: 0,
  ambiguousPackageNames: 0,
});

const SCOPE_ID_FIELDS = Object.freeze([
  'authorizedProjectIds',
  'authorizedWorkspaceIds',
  'authorizedRepoIds',
  'restrictedProjectIds',
  'restrictedWorkspaceIds',
  'restrictedRepoIds',
]);

// Mirrors packages/shall-product/src/onboardingDiscovery.js (package.json
// normalizer): a safe npm package name / version spec never carries a secret.
const SAFE_NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SAFE_VERSION_SPEC = /^(?:workspace:(?:\*|[\^~]|[\^~]?[vV]?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?)|[\^~]?[vV]?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?|\*|latest|next)$/;
const SECRET_LIKE_VALUE = /(?:gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{20,})/;
const SAFE_CONTRACT_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const DEPENDENCY_SECTIONS = Object.freeze([
  Object.freeze({ section: 'dependencies', scope: 'runtime' }),
  Object.freeze({ section: 'devDependencies', scope: 'development' }),
  Object.freeze({ section: 'peerDependencies', scope: 'peer' }),
  Object.freeze({ section: 'optionalDependencies', scope: 'optional' }),
]);
const DEPENDENCY_SCOPE_RANK = Object.freeze({ runtime: 0, development: 1, peer: 2, optional: 3 });
const DEPENDENCY_SCOPE_TOKEN = Object.freeze({
  runtime: null,
  development: PROJECT_GRAPH_ADAPTER_UNKNOWNS.devDependency,
  peer: PROJECT_GRAPH_ADAPTER_UNKNOWNS.peerDependency,
  optional: PROJECT_GRAPH_ADAPTER_UNKNOWNS.optionalDependency,
});

const CONTRACT_KINDS = Object.freeze({
  api_spec: 'api_spec',
  api: 'api_spec',
  contract: 'api_spec',
  openapi: 'api_spec',
  event: 'event',
  events: 'event',
  schema: 'schema',
  json_schema: 'schema',
  db_schema: 'schema',
});
const CONTRACT_EDGE_KIND = Object.freeze({
  api_spec: 'consumes_api',
  event: 'consumes_event',
  schema: 'uses_schema',
});

export class ProjectGraphAdapterError extends Error {
  constructor(code, message, options) {
    super(message ?? code);
    this.name = 'ProjectGraphAdapterError';
    this.code = code;
    if (options !== null && typeof options === 'object') {
      if (typeof options.errcode === 'number' && Number.isFinite(options.errcode)) this.errcode = options.errcode;
      if (options.cause !== undefined) this.cause = options.cause;
    }
  }
}

function sqliteErrorOptions(error) {
  if (error === null || typeof error !== 'object') return undefined;
  const options = { cause: error };
  if (typeof error.errcode === 'number' && Number.isFinite(error.errcode)) options.errcode = error.errcode;
  return options;
}

/**
 * SHA-256 over the canonical JSON of the adapter provenance object, computed
 * with the pure core's canonical JSON digest (domain-separated wrapper). This
 * is an additive unkeyed integrity check (like the graph digest): it detects
 * changed counters/notes, not a writer that can recompute content and digest.
 */
export function digestProjectGraphProvenance(provenance) {
  return digestProjectDependencyGraph({
    schema: PROJECT_DEPENDENCY_GRAPH_SCHEMA,
    version: 1,
    provenance,
  });
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nonEmptyString = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

function fail(code, message) {
  throw new ProjectGraphAdapterError(code, message);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function uniqueSorted(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value !== ''))].sort(compareStrings);
}

function safeIsoFromMs(ms) {
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Normalize a caller-supplied timestamp; never reads a clock. */
function toIso(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return safeIsoFromMs(value.getTime());
  if (typeof value === 'number') return Number.isFinite(value) ? safeIsoFromMs(value) : null;
  if (typeof value === 'string' && value.trim() !== '') return safeIsoFromMs(Date.parse(value));
  return null;
}

function revisionValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '' || trimmed.length > 200 || looksLikeSecret(trimmed)) return null;
    return trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Redact + bound a label; returns null when nothing safe remains. */
function labelOf(value, maxLength = MAX_ID_LABEL) {
  if (typeof value === 'string') {
    const redacted = redactSecrets(value, maxLength);
    return redacted === '' ? null : redacted;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const redacted = redactSecrets(String(value), maxLength);
    return redacted === '' ? null : redacted;
  }
  return null;
}

function looksLikeSecret(value) {
  return typeof value === 'string' && SECRET_LIKE_VALUE.test(value);
}

function safePackageName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  if (name.length === 0 || name.length > 214 || !SAFE_NPM_NAME.test(name) || looksLikeSecret(name)) return null;
  return name;
}

function safePackageVersion(value) {
  if (typeof value !== 'string') return null;
  const version = value.trim();
  if (version.length === 0 || version.length > 100 || !SAFE_VERSION_SPEC.test(version) || looksLikeSecret(version)) return null;
  return version;
}

function safeContractKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (!SAFE_CONTRACT_KEY.test(key) || looksLikeSecret(key)) return null;
  return key;
}

function normalizeContractKind(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/[-\s]+/g, '_');
  return CONTRACT_KINDS[normalized] ?? null;
}

function contractNodeId(projectId, contractKey) {
  return `contract:${encodeURIComponent(projectId)}:${encodeURIComponent(contractKey)}`;
}

export function projectGraphProjectNodeId(projectId) {
  return `project:${projectId}`;
}

export function projectGraphContractNodeId(projectId, contractKey) {
  return contractNodeId(projectId, contractKey);
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

function readIdList(value, label, code) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(code, `${label} must be an array of identifiers`);
  const out = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      fail(code, `${label} must contain non-empty string identifiers`);
    }
    out.add(item.trim());
  }
  return [...out].sort(compareStrings);
}

function normalizeScope(scope) {
  if (!isRecord(scope)) fail('project_graph/invalid_scope', 'scope must be a plain object');
  const normalized = {};
  for (const field of SCOPE_ID_FIELDS) {
    normalized[field] = readIdList(scope[field], field, 'project_graph/invalid_scope');
  }
  if (
    normalized.authorizedProjectIds.length === 0
    && normalized.authorizedWorkspaceIds.length === 0
    && normalized.authorizedRepoIds.length === 0
  ) {
    fail('project_graph/invalid_scope', 'scope must authorize at least one project, workspace or repository');
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// SQLite loader — ID-only authorization first, content second
// ---------------------------------------------------------------------------

function queryAll(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch (error) {
    throw new ProjectGraphAdapterError(
      'project_graph/sqlite_read_failed',
      `could not read project graph sources: ${error?.message ?? error}`,
      sqliteErrorOptions(error),
    );
  }
}

function countRows(db, table) {
  const row = queryAll(db, `SELECT COUNT(*) AS n FROM ${table}`)[0];
  return typeof row?.n === 'number' ? row.n : Number(row?.n ?? 0);
}

function fetchRowsByIds(db, table, columns, ids) {
  const list = [...ids].sort(compareStrings);
  const rows = [];
  for (let offset = 0; offset < list.length; offset += 400) {
    const chunk = list.slice(offset, offset + 400);
    const placeholders = chunk.map(() => '?').join(', ');
    rows.push(...queryAll(db, `SELECT ${columns} FROM ${table} WHERE id IN (${placeholders})`, chunk));
  }
  return rows;
}

// The loader itself redacts and bounds every persisted text label, so even the
// intermediate sources snapshot is content-free/redacted; the mapper redacts
// again (idempotent) when it composes labels such as owner/name.
function mapWorkspaceRow(row) {
  return {
    id: row.id,
    name: labelOf(row.name, MAX_ID_LABEL) ?? '',
  };
}

function mapProjectRow(row) {
  return {
    id: row.id,
    workspaceId: typeof row.workspace_id === 'string' ? row.workspace_id : null,
    name: labelOf(row.name, MAX_ID_LABEL) ?? '',
  };
}

function mapRepositoryRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    provider: typeof row.provider === 'string' ? labelOf(row.provider, MAX_ID_LABEL) : null,
    owner: typeof row.owner === 'string' ? labelOf(row.owner, MAX_ID_LABEL) : null,
    name: labelOf(row.name, 200) ?? '',
    defaultBranch: typeof row.default_branch === 'string' ? labelOf(row.default_branch, MAX_ID_LABEL) : null,
  };
}

/**
 * Load the authorized project/workspace/repository skeleton from SQLite.
 *
 * Authorization happens in two phases:
 *   1. ID-only tuples (`projects.id/workspace_id`, `workspaces.id`,
 *      `repositories.id/project_id`) resolve the effective allowlist.
 *   2. Only then are the allowlisted content columns selected, using
 *      `WHERE id IN (...)` built from the resolved ids.
 * Restricted ids always win. Rows outside the effective scope are dropped
 * before their content is read and appear only as aggregate counts.
 *
 * @param {object} db node:sqlite DatabaseSync-like handle exposing prepare()
 * @param {object} scope `{ authorizedProjectIds?, authorizedWorkspaceIds?, authorizedRepoIds?,
 *   restrictedProjectIds?, restrictedWorkspaceIds?, restrictedRepoIds? }`
 * @returns {object} deeply frozen shall.projectGraphAdapter.sources.v1
 */
export function loadProjectGraphSources(db, scope) {
  if (!db || typeof db.prepare !== 'function') fail('project_graph/invalid_db', 'db must expose prepare()');
  const wanted = normalizeScope(scope);

  const restrictedProjects = new Set(wanted.restrictedProjectIds);
  const restrictedWorkspaces = new Set(wanted.restrictedWorkspaceIds);
  const restrictedRepos = new Set(wanted.restrictedRepoIds);

  // Phase 1 — identifiers and foreign-key ids only. No name/description/path.
  const projectTuples = queryAll(db, 'SELECT id, workspace_id FROM projects ORDER BY id ASC');
  const workspaceTuples = queryAll(db, 'SELECT id FROM workspaces ORDER BY id ASC');
  const repoTuples = queryAll(db, 'SELECT id, project_id FROM repositories ORDER BY id ASC');

  const projectWorkspace = new Map();
  const projectsByWorkspace = new Map();
  for (const row of projectTuples) {
    if (typeof row.id !== 'string' || row.id === '') continue;
    const workspaceId = typeof row.workspace_id === 'string' ? row.workspace_id : null;
    projectWorkspace.set(row.id, workspaceId);
    if (workspaceId !== null) {
      if (!projectsByWorkspace.has(workspaceId)) projectsByWorkspace.set(workspaceId, []);
      projectsByWorkspace.get(workspaceId).push(row.id);
    }
  }
  const knownWorkspaces = new Set();
  for (const row of workspaceTuples) {
    if (typeof row.id === 'string' && row.id !== '') knownWorkspaces.add(row.id);
  }
  const repoProject = new Map();
  for (const row of repoTuples) {
    if (typeof row.id !== 'string' || row.id === '') continue;
    repoProject.set(row.id, typeof row.project_id === 'string' ? row.project_id : null);
  }

  const effectiveProjects = new Set();
  for (const projectId of wanted.authorizedProjectIds) {
    if (!projectWorkspace.has(projectId) || restrictedProjects.has(projectId)) continue;
    const workspaceId = projectWorkspace.get(projectId);
    if (workspaceId !== null && restrictedWorkspaces.has(workspaceId)) continue;
    effectiveProjects.add(projectId);
  }
  for (const workspaceId of wanted.authorizedWorkspaceIds) {
    if (!knownWorkspaces.has(workspaceId) || restrictedWorkspaces.has(workspaceId)) continue;
    for (const projectId of projectsByWorkspace.get(workspaceId) ?? []) {
      if (restrictedProjects.has(projectId)) continue;
      const projectWorkspaceId = projectWorkspace.get(projectId);
      if (projectWorkspaceId !== null && restrictedWorkspaces.has(projectWorkspaceId)) continue;
      effectiveProjects.add(projectId);
    }
  }
  for (const repoId of wanted.authorizedRepoIds) {
    if (restrictedRepos.has(repoId)) continue;
    const projectId = repoProject.get(repoId);
    if (projectId === null || projectId === undefined || !projectWorkspace.has(projectId)) continue;
    if (restrictedProjects.has(projectId)) continue;
    const workspaceId = projectWorkspace.get(projectId);
    if (workspaceId !== null && restrictedWorkspaces.has(workspaceId)) continue;
    effectiveProjects.add(projectId);
  }

  const effectiveWorkspaces = new Set();
  for (const workspaceId of wanted.authorizedWorkspaceIds) {
    if (knownWorkspaces.has(workspaceId) && !restrictedWorkspaces.has(workspaceId)) effectiveWorkspaces.add(workspaceId);
  }
  for (const projectId of effectiveProjects) {
    const workspaceId = projectWorkspace.get(projectId);
    if (workspaceId !== null && !restrictedWorkspaces.has(workspaceId)) effectiveWorkspaces.add(workspaceId);
  }

  const effectiveRepos = new Set();
  for (const [repoId, projectId] of repoProject) {
    if (projectId !== null && effectiveProjects.has(projectId) && !restrictedRepos.has(repoId)) effectiveRepos.add(repoId);
  }

  if (effectiveProjects.size === 0 && effectiveWorkspaces.size === 0) {
    fail('project_graph/empty_authorized_scope', 'scope did not authorize any persisted project or workspace');
  }

  // Phase 2 — authorized content columns only.
  const workspaces = fetchRowsByIds(db, 'workspaces', 'id, name', effectiveWorkspaces)
    .map(mapWorkspaceRow)
    .filter((row) => typeof row.id === 'string' && row.id !== '')
    .sort((a, b) => compareStrings(a.id, b.id));
  const projects = fetchRowsByIds(db, 'projects', 'id, workspace_id, name', effectiveProjects)
    .map(mapProjectRow)
    .filter((row) => typeof row.id === 'string' && row.id !== '')
    .sort((a, b) => compareStrings(a.id, b.id));
  const repositories = fetchRowsByIds(db, 'repositories', 'id, project_id, provider, owner, name, default_branch', effectiveRepos)
    .map(mapRepositoryRow)
    .filter((row) => typeof row.id === 'string' && row.id !== '')
    .sort((a, b) => compareStrings(a.id, b.id));

  const totalWorkspaces = countRows(db, 'workspaces');
  const totalProjects = countRows(db, 'projects');
  const totalRepositories = countRows(db, 'repositories');

  return deepFreeze({
    schema: PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA,
    version: PROJECT_GRAPH_ADAPTER_VERSION,
    readOnly: true,
    source: 'sqlite',
    scope: {
      authorizedProjectIds: [...effectiveProjects].sort(compareStrings),
      authorizedWorkspaceIds: [...effectiveWorkspaces].sort(compareStrings),
      authorizedRepoIds: [...effectiveRepos].sort(compareStrings),
      restrictedProjectIds: [...restrictedProjects].sort(compareStrings),
      restrictedWorkspaceIds: [...restrictedWorkspaces].sort(compareStrings),
      restrictedRepoIds: [...restrictedRepos].sort(compareStrings),
    },
    workspaces,
    projects,
    repositories,
    counts: {
      workspaces: workspaces.length,
      projects: projects.length,
      repositories: repositories.length,
    },
    excluded: {
      workspaces: Math.max(0, totalWorkspaces - workspaces.length),
      projects: Math.max(0, totalProjects - projects.length),
      repositories: Math.max(0, totalRepositories - repositories.length),
    },
  });
}

// ---------------------------------------------------------------------------
// Sources validation (pure, defensive — the mapper re-gates content)
// ---------------------------------------------------------------------------

function normalizeSources(sources) {
  if (!isRecord(sources)
    || sources.schema !== PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA
    || sources.version !== PROJECT_GRAPH_ADAPTER_VERSION) {
    fail('project_graph/invalid_sources', 'sources must be a shall.projectGraphAdapter.sources.v1 snapshot');
  }
  if (!isRecord(sources.scope)) fail('project_graph/invalid_sources', 'sources.scope must be a plain object');
  const scope = {};
  for (const field of SCOPE_ID_FIELDS) {
    scope[field] = readIdList(sources.scope[field], field, 'project_graph/invalid_sources');
  }
  if (scope.authorizedProjectIds.length === 0 && scope.authorizedWorkspaceIds.length === 0 && scope.authorizedRepoIds.length === 0) {
    fail('project_graph/invalid_sources', 'sources.scope must authorize at least one project, workspace or repository');
  }
  for (const key of ['workspaces', 'projects', 'repositories']) {
    if (!Array.isArray(sources[key])) fail('project_graph/invalid_sources', `sources.${key} must be an array`);
  }

  const authorizedProjects = new Set(scope.authorizedProjectIds);
  const authorizedWorkspaces = new Set(scope.authorizedWorkspaceIds);
  const authorizedRepos = new Set(scope.authorizedRepoIds);
  const restrictedProjects = new Set(scope.restrictedProjectIds);
  const restrictedWorkspaces = new Set(scope.restrictedWorkspaceIds);
  const restrictedRepos = new Set(scope.restrictedRepoIds);

  const workspaces = [];
  for (const row of sources.workspaces) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id === '') continue;
    if (!authorizedWorkspaces.has(row.id) || restrictedWorkspaces.has(row.id)) continue;
    workspaces.push({ id: row.id, name: typeof row.name === 'string' ? row.name : '' });
  }
  const workspaceById = new Map(workspaces.map((row) => [row.id, row]));

  const projects = [];
  for (const row of sources.projects) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id === '') continue;
    if (!authorizedProjects.has(row.id) || restrictedProjects.has(row.id)) continue;
    const workspaceId = typeof row.workspaceId === 'string' ? row.workspaceId : null;
    if (workspaceId === null || !workspaceById.has(workspaceId) || restrictedWorkspaces.has(workspaceId)) continue;
    projects.push({
      id: row.id,
      workspaceId,
      name: typeof row.name === 'string' ? row.name : '',
    });
  }
  const projectById = new Map(projects.map((row) => [row.id, row]));

  const repositories = [];
  for (const row of sources.repositories) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id === '') continue;
    if (!authorizedRepos.has(row.id) || restrictedRepos.has(row.id)) continue;
    if (typeof row.projectId !== 'string' || !projectById.has(row.projectId)) continue;
    repositories.push({
      id: row.id,
      projectId: row.projectId,
      owner: typeof row.owner === 'string' ? row.owner : null,
      name: typeof row.name === 'string' ? row.name : '',
    });
  }
  repositories.sort((a, b) => compareStrings(a.id, b.id));

  const repositoriesByProject = new Map();
  for (const repo of repositories) {
    if (!repositoriesByProject.has(repo.projectId)) repositoriesByProject.set(repo.projectId, []);
    repositoriesByProject.get(repo.projectId).push(repo);
  }
  const primaryRepoByProject = new Map();
  for (const [projectId, list] of repositoriesByProject) {
    primaryRepoByProject.set(projectId, list[0]?.id ?? null);
  }

  if (projects.length === 0 && workspaces.length === 0) {
    fail('project_graph/invalid_sources', 'sources did not contain any authorized persisted project or workspace');
  }

  return {
    scope: {
      authorizedRepoIds: repositories.map((row) => row.id).sort(compareStrings),
      authorizedWorkspaceIds: workspaces.map((row) => row.id).sort(compareStrings),
      authorizedProjectIds: projects.map((row) => row.id).sort(compareStrings),
      restrictedRepoIds: scope.restrictedRepoIds,
      restrictedWorkspaceIds: scope.restrictedWorkspaceIds,
      restrictedProjectIds: scope.restrictedProjectIds,
    },
    workspaces: [...workspaces].sort((a, b) => compareStrings(a.id, b.id)),
    projects: [...projects].sort((a, b) => compareStrings(a.id, b.id)),
    repositories,
    projectsById: projectById,
    primaryRepoByProject,
    excluded: {
      workspaces: Number.isInteger(sources.excluded?.workspaces) ? sources.excluded.workspaces : 0,
      projects: Number.isInteger(sources.excluded?.projects) ? sources.excluded.projects : 0,
      repositories: Number.isInteger(sources.excluded?.repositories) ? sources.excluded.repositories : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Authorized observation collection + allowlisted parsing
// ---------------------------------------------------------------------------

function collectAuthorizedObservations(observations, authorizedProjectIds) {
  const stats = { supplied: 0, authorized: 0, excluded: 0 };
  const byProject = new Map();
  if (observations === undefined || observations === null) return { byProject, stats };

  if (Array.isArray(observations)) {
    stats.supplied = observations.length;
    for (const raw of observations) {
      // Authorization gate happens on the project key only; nothing else is read
      // for an unauthorized entry.
      if (!isRecord(raw)) { stats.excluded += 1; continue; }
      const projectId = nonEmptyString(raw.projectId);
      if (projectId === null || !authorizedProjectIds.has(projectId)) { stats.excluded += 1; continue; }
      if (byProject.has(projectId)) {
        fail('project_graph/duplicate_observation', 'the same authorized project has more than one observation');
      }
      byProject.set(projectId, raw);
    }
  } else if (isRecord(observations)) {
    const keys = Object.keys(observations).sort(compareStrings);
    stats.supplied = keys.length;
    for (const projectId of keys) {
      // Gate on the map key before touching the value.
      if (!authorizedProjectIds.has(projectId)) { stats.excluded += 1; continue; }
      const raw = observations[projectId];
      if (!isRecord(raw)) fail('project_graph/invalid_observation', 'an authorized project observation must be a plain object');
      const declared = nonEmptyString(raw.projectId);
      if (declared !== null && declared !== projectId) {
        fail('project_graph/invalid_observation', 'observation projectId does not match its map key');
      }
      byProject.set(projectId, raw);
    }
  } else {
    fail('project_graph/invalid_observations', 'observations must be an array, an object keyed by projectId, or null');
  }

  stats.authorized = byProject.size;
  return { byProject, stats };
}

function emptyParsedObservation(projectId) {
  return {
    projectId,
    observedAt: null,
    revision: null,
    previousRevision: null,
    packageJson: {
      state: 'missing',
      name: null,
      version: null,
      dependencies: [],
    },
    contracts: [],
    consumes: [],
  };
}

function parseDependencies(packageJson, stats) {
  const byName = new Map();
  for (const { section, scope } of DEPENDENCY_SECTIONS) {
    const entries = packageJson[section];
    if (!isRecord(entries)) continue;
    for (const rawName of Object.keys(entries).sort(compareStrings)) {
      const name = safePackageName(rawName);
      if (name === null) { stats.dependencyNames += 1; continue; }
      if (typeof entries[rawName] !== 'string') { stats.dependencyEntries += 1; continue; }
      const existing = byName.get(name);
      if (existing !== undefined) {
        stats.duplicateDependencyDeclarations += 1;
        if (DEPENDENCY_SCOPE_RANK[scope] < DEPENDENCY_SCOPE_RANK[existing.scope]) {
          byName.set(name, { name, scope, section });
        }
        continue;
      }
      byName.set(name, { name, scope, section });
    }
  }
  return [...byName.values()].sort((a, b) => compareStrings(a.name, b.name));
}

function parsePackageJson(rawPackageJson, stats) {
  const out = { state: 'missing', name: null, version: null, dependencies: [] };
  if (rawPackageJson === undefined || rawPackageJson === null) return out;
  let packageJson = rawPackageJson;
  if (typeof packageJson === 'string') {
    if (packageJson.length > MAX_MANIFEST_CHARS) { out.state = 'invalid'; return out; }
    try {
      packageJson = JSON.parse(packageJson);
    } catch {
      out.state = 'invalid';
      return out;
    }
  }
  if (!isRecord(packageJson)) { out.state = 'invalid'; return out; }
  out.state = 'ok';
  out.name = safePackageName(packageJson.name);
  out.version = safePackageVersion(packageJson.version);
  if (packageJson.version !== undefined && packageJson.version !== null && out.version === null) stats.packageVersions += 1;
  out.dependencies = parseDependencies(packageJson, stats);
  if (out.name === null) stats.packageNameMissing += 1;
  return out;
}

function parseContracts(rawContracts, observedAt, stats) {
  const out = [];
  if (rawContracts === undefined || rawContracts === null) return out;
  if (!Array.isArray(rawContracts)) { stats.contracts += 1; return out; }
  const seen = new Set();
  for (const entry of rawContracts) {
    if (!isRecord(entry)) { stats.contracts += 1; continue; }
    const key = safeContractKey(entry.key ?? entry.contractKey);
    const kind = normalizeContractKind(entry.kind ?? entry.type);
    if (key === null || kind === null) { stats.contracts += 1; continue; }
    if (seen.has(key)) fail('project_graph/duplicate_contract', 'an authorized project observation declares the same contract key more than once');
    seen.add(key);
    out.push({
      key,
      kind,
      name: labelOf(entry.name, MAX_ID_LABEL) ?? key,
      version: entry.version === undefined || entry.version === null ? null : labelOf(entry.version, MAX_VERSION_LABEL),
      revision: revisionValue(entry.revision),
      previousRevision: revisionValue(entry.previousRevision),
      observedAt: toIso(entry.observedAt) ?? observedAt,
    });
  }
  out.sort((a, b) => compareStrings(a.key, b.key));
  return out;
}

function parseConsumes(rawConsumes, observedAt, stats) {
  const out = [];
  if (rawConsumes === undefined || rawConsumes === null) return out;
  if (!Array.isArray(rawConsumes)) { stats.consumptions += 1; return out; }
  for (const entry of rawConsumes) {
    if (!isRecord(entry)) { stats.consumptions += 1; continue; }
    const ownerProjectId = nonEmptyString(entry.ownerProjectId ?? entry.projectId);
    const contractKey = safeContractKey(entry.contractKey ?? entry.key);
    if (ownerProjectId === null || contractKey === null) { stats.consumptions += 1; continue; }
    out.push({
      ownerProjectId,
      contractKey,
      revision: revisionValue(entry.revision),
      observedAt: toIso(entry.observedAt) ?? observedAt,
    });
  }
  return out;
}

function parseObservation(projectId, raw, stats) {
  const observedAt = toIso(raw.observedAt);
  const parsed = emptyParsedObservation(projectId);
  parsed.observedAt = observedAt;
  parsed.revision = revisionValue(raw.revision);
  parsed.previousRevision = revisionValue(raw.previousRevision);
  parsed.packageJson = parsePackageJson(raw.packageJson, stats);
  parsed.contracts = parseContracts(raw.contracts, observedAt, stats);
  parsed.consumes = parseConsumes(raw.consumes, observedAt, stats);
  return parsed;
}

// ---------------------------------------------------------------------------
// Pure mapping: authorized sources + observations -> core input
// ---------------------------------------------------------------------------

function scopeOf(projectId, project, primaryRepoByProject) {
  return {
    projectId,
    workspaceId: project.workspaceId,
    repoId: primaryRepoByProject.get(projectId) ?? null,
  };
}

function nodeBase(id, kind, scope, name) {
  return {
    id,
    kind,
    repoId: scope.repoId ?? null,
    workspaceId: scope.workspaceId ?? null,
    projectId: scope.projectId ?? null,
    name,
  };
}

function addNode(nodeMap, node) {
  if (nodeMap.has(node.id)) fail('project_graph/node_id_collision', 'the adapter derived two nodes with the same id');
  nodeMap.set(node.id, node);
}

function addEdge(edgeMap, edge) {
  if (edgeMap.has(edge.id)) fail('project_graph/node_id_collision', 'the adapter derived two edges with the same id');
  edgeMap.set(edge.id, edge);
}

function projectUnknowns(parsed) {
  if (parsed === null || parsed === undefined) return [PROJECT_GRAPH_ADAPTER_UNKNOWNS.manifestMissing];
  if (parsed.packageJson.state === 'missing') return [PROJECT_GRAPH_ADAPTER_UNKNOWNS.manifestMissing];
  if (parsed.packageJson.state === 'invalid') return [PROJECT_GRAPH_ADAPTER_UNKNOWNS.manifestInvalid];
  if (parsed.packageJson.name === null) return [PROJECT_GRAPH_ADAPTER_UNKNOWNS.packageNameMissing];
  return [];
}

function buildGraphInput(validated, parsedByProject) {
  const { projects, workspaces, repositories, primaryRepoByProject } = validated;
  const stats = { ...DEFAULT_OMITTED };
  const nodeMap = new Map();
  const edgeMap = new Map();

  for (const workspace of workspaces) {
    addNode(nodeMap, {
      id: `workspace:${workspace.id}`,
      kind: 'workspace',
      workspaceId: workspace.id,
      name: labelOf(workspace.name, MAX_ID_LABEL) ?? workspace.id,
      lastValidatedAt: null,
    });
  }

  for (const repo of repositories) {
    const project = validated.projectsById.get(repo.projectId);
    const scopeForRepo = scopeOf(project.id, project, primaryRepoByProject);
    const label = repo.owner !== null && repo.name !== '' ? `${repo.owner}/${repo.name}` : repo.name;
    addNode(nodeMap, {
      ...nodeBase(`repository:${repo.id}`, 'repository', scopeForRepo, labelOf(label, 200) ?? repo.id),
      repoId: repo.id,
      lastValidatedAt: null,
    });
  }

  for (const project of projects) {
    const parsed = parsedByProject.get(project.id) ?? null;
    const scopeForProject = scopeOf(project.id, project, primaryRepoByProject);
    addNode(nodeMap, {
      ...nodeBase(projectGraphProjectNodeId(project.id), 'project', scopeForProject, labelOf(project.name, MAX_ID_LABEL) ?? project.id),
      revision: parsed?.revision ?? null,
      previousRevision: parsed?.previousRevision ?? null,
      version: parsed?.packageJson.version ?? null,
      lastValidatedAt: parsed?.observedAt ?? null,
      unknowns: projectUnknowns(parsed),
    });
  }

  const ownersByPackageName = new Map();
  for (const project of projects) {
    const parsed = parsedByProject.get(project.id) ?? null;
    const name = parsed?.packageJson.name ?? null;
    if (name === null) continue;
    if (!ownersByPackageName.has(name)) ownersByPackageName.set(name, []);
    ownersByPackageName.get(name).push(project.id);
  }
  for (const owners of ownersByPackageName.values()) {
    owners.sort(compareStrings);
    if (owners.length > 1) stats.ambiguousPackageNames += 1;
  }

  let manifestNodeCount = 0;
  let packageNodeCount = 0;
  for (const project of projects) {
    const parsed = parsedByProject.get(project.id) ?? null;
    if (parsed === null) continue;
    const scopeForProject = scopeOf(project.id, project, primaryRepoByProject);
    const pkg = parsed.packageJson;

    if (pkg.state === 'ok') {
      const nameMissing = pkg.name === null;
      addNode(nodeMap, {
        ...nodeBase(`manifest:${project.id}:package.json`, 'manifest', scopeForProject, 'package.json'),
        path: 'package.json',
        version: pkg.version,
        revision: parsed.revision,
        lastValidatedAt: parsed.observedAt,
        unknowns: nameMissing ? [PROJECT_GRAPH_ADAPTER_UNKNOWNS.packageNameMissing] : [],
      });
      manifestNodeCount += 1;
    }

    if (pkg.name === null) continue;
    const owners = ownersByPackageName.get(pkg.name) ?? [];
    const nodeId = owners.length === 1 ? `package:${pkg.name}` : `package:${project.id}:${pkg.name}`;
    addNode(nodeMap, {
      ...nodeBase(nodeId, 'shared_package', scopeForProject, pkg.name),
      version: pkg.version,
      revision: parsed.revision,
      lastValidatedAt: parsed.observedAt,
      unknowns: [],
    });
    packageNodeCount += 1;
  }

  const contractNodeByLookup = new Map();
  let contractNodeCount = 0;
  for (const project of projects) {
    const parsed = parsedByProject.get(project.id) ?? null;
    if (parsed === null) continue;
    const scopeForProject = scopeOf(project.id, project, primaryRepoByProject);
    for (const contract of parsed.contracts) {
      const nodeId = contractNodeId(project.id, contract.key);
      addNode(nodeMap, {
        ...nodeBase(nodeId, contract.kind, scopeForProject, contract.name),
        version: contract.version,
        revision: contract.revision,
        previousRevision: contract.previousRevision,
        lastValidatedAt: contract.observedAt,
        unknowns: [],
      });
      contractNodeByLookup.set(`${project.id}\u0000${contract.key}`, { nodeId, kind: contract.kind });
      contractNodeCount += 1;
    }
  }

  let packageDependencyEdges = 0;
  for (const project of projects) {
    const parsed = parsedByProject.get(project.id) ?? null;
    if (parsed === null) continue;
    const scopeForProject = scopeOf(project.id, project, primaryRepoByProject);

    for (const dependency of parsed.packageJson.dependencies) {
      if (dependency.name === parsed.packageJson.name) { stats.selfDependencies += 1; continue; }
      const owners = ownersByPackageName.get(dependency.name) ?? [];
      let targetNodeId;
      let extraUnknown = null;
      if (owners.length === 1) {
        targetNodeId = `package:${dependency.name}`;
      } else {
        targetNodeId = `package:${project.id}:${dependency.name}`;
        if (!nodeMap.has(targetNodeId)) {
          addNode(nodeMap, {
            ...nodeBase(targetNodeId, 'shared_package', scopeForProject, dependency.name),
            version: null,
            revision: null,
            lastValidatedAt: null,
            unknowns: [],
          });
          packageNodeCount += 1;
        }
        extraUnknown = owners.length > 1
          ? PROJECT_GRAPH_ADAPTER_UNKNOWNS.ambiguousPackageName
          : PROJECT_GRAPH_ADAPTER_UNKNOWNS.externalPackage;
      }
      const scopeToken = DEPENDENCY_SCOPE_TOKEN[dependency.scope];
      const unknowns = uniqueSorted([scopeToken, extraUnknown].filter((token) => token !== null));
      addEdge(edgeMap, {
        id: `dependency:${project.id}:${dependency.name}`,
        kind: 'depends_on',
        from: projectGraphProjectNodeId(project.id),
        to: targetNodeId,
        source: { kind: 'package_json', ref: `package.json#${dependency.section}` },
        confidence: 'declared',
        pinnedRevision: null,
        lastValidatedAt: parsed.observedAt,
        unknowns,
      });
      packageDependencyEdges += 1;
    }

    const seenConsumptionEdges = new Map();
    for (const use of parsed.consumes) {
      const contract = contractNodeByLookup.get(`${use.ownerProjectId}\u0000${use.contractKey}`);
      if (contract === undefined) { stats.unresolvedConsumptions += 1; continue; }
      const id = `contract-use:${encodeURIComponent(project.id)}:${encodeURIComponent(use.ownerProjectId)}:${encodeURIComponent(use.contractKey)}`;
      const edge = {
        id,
        kind: CONTRACT_EDGE_KIND[contract.kind],
        from: projectGraphProjectNodeId(project.id),
        to: contract.nodeId,
        source: { kind: 'contract_observation', ref: 'contracts#consumes' },
        confidence: 'declared',
        pinnedRevision: use.revision,
        lastValidatedAt: use.observedAt,
        unknowns: [],
      };
      const identity = `${edge.kind}|${edge.from}|${edge.to}|${edge.pinnedRevision ?? ''}|${edge.lastValidatedAt ?? ''}`;
      const existing = seenConsumptionEdges.get(id);
      if (existing !== undefined) {
        if (existing !== identity) {
          stats.conflictingConsumptions += 1;
          fail('project_graph/conflicting_contract_consumption', 'the same contract consumption was observed with conflicting revision/timestamp');
        }
        continue;
      }
      seenConsumptionEdges.set(id, identity);
      addEdge(edgeMap, edge);
    }
  }

  for (const edge of edgeMap.values()) {
    if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) {
      fail('project_graph/node_id_collision', 'the adapter derived an edge whose endpoint is not present');
    }
  }

  const edges = [...edgeMap.values()].sort((a, b) => compareStrings(a.id, b.id));
  return {
    stats,
    nodes: [...nodeMap.values()].sort((a, b) => compareStrings(a.id, b.id)),
    edges,
    counts: {
      manifestNodes: manifestNodeCount,
      packageNodes: packageNodeCount,
      contractNodes: contractNodeCount,
      packageDependencyEdges,
      contractConsumptionEdges: edges.filter((edge) => edge.source.kind === 'contract_observation').length,
    },
  };
}

/**
 * Pure mapping from an authorized source snapshot + per-project caller
 * observations into the input accepted by buildProjectDependencyGraph.
 *
 * The observation object shape is allowlisted:
 *   { projectId, packageJson?: object|string, contracts?: [...], consumes?: [...],
 *     observedAt?, revision?, previousRevision? }
 * Only those fields are read. Observations for projects outside the authorized
 * scope are skipped before any other field is inspected.
 *
 * @param {object} sources shall.projectGraphAdapter.sources.v1 (or equivalent)
 * @param {Array|object|null} observations per-project observations (array or object keyed by projectId)
 * @returns {object} deeply frozen { schema, version, readOnly, input, provenance, limitations }
 */
export function mapProjectGraphInput(sources, observations) {
  const validated = normalizeSources(sources);
  const authorizedProjects = new Set(validated.projects.map((project) => project.id));
  const collected = collectAuthorizedObservations(observations, authorizedProjects);

  const parseStats = { ...DEFAULT_OMITTED, packageNameMissing: 0 };
  const parsedByProject = new Map();
  for (const projectId of [...collected.byProject.keys()].sort(compareStrings)) {
    parsedByProject.set(projectId, parseObservation(projectId, collected.byProject.get(projectId), parseStats));
  }

  const built = buildGraphInput(validated, parsedByProject);
  // Parse stats (dependency values, contract entries) and graph-build stats
  // (self/ambiguous/unresolved/conflict) are disjoint counters; sum both.
  const omitted = { packageNameMissing: parseStats.packageNameMissing };
  for (const key of Object.keys(DEFAULT_OMITTED)) {
    omitted[key] = (parseStats[key] ?? 0) + (built.stats[key] ?? 0);
  }

  let suppliedWithPackageJson = 0;
  let missingManifest = 0;
  let invalidManifest = 0;
  for (const parsed of parsedByProject.values()) {
    if (parsed.packageJson.state === 'ok') suppliedWithPackageJson += 1;
    else if (parsed.packageJson.state === 'invalid') invalidManifest += 1;
    else missingManifest += 1;
  }
  const projectsWithoutObservation = validated.projects
    .filter((project) => !parsedByProject.has(project.id)).length;

  const notes = [];
  if (collected.stats.excluded > 0) {
    notes.push(`${collected.stats.excluded} supplied observation(s) were not for an authorized project and were skipped before reading their content.`);
  }
  if (missingManifest > 0) {
    notes.push(`${missingManifest} authorized project(s) had no supplied package.json observation and carry package_manifest_missing; no package edges were invented for them.`);
  }
  if (invalidManifest > 0) {
    notes.push(`${invalidManifest} authorized project observation(s) had an invalid packageJson value and carry package_manifest_invalid; no package edges were invented for them.`);
  }
  if (validated.excluded.projects > 0) {
    notes.push(`${validated.excluded.projects} persisted project row(s) outside the effective authorized scope were not read; only this aggregate count is exposed.`);
  }
  if (omitted.ambiguousPackageNames > 0) {
    notes.push(`${omitted.ambiguousPackageNames} package name(s) were declared by more than one authorized project; those dependencies were mapped to per-consumer package nodes with ambiguous_package_name instead of guessing an owner.`);
  }
  if (omitted.unresolvedConsumptions > 0) {
    notes.push(`${omitted.unresolvedConsumptions} contract consumption reference(s) did not resolve to a contract declared by an authorized project and produced no edge.`);
  }
  if (omitted.dependencyNames + omitted.dependencyEntries + omitted.packageVersions + omitted.contracts + omitted.consumptions > 0) {
    notes.push('Unsafe or malformed observation entries were omitted and counted; their raw values were not copied.');
  }

  const input = {
    scope: validated.scope,
    nodes: built.nodes,
    edges: built.edges,
  };

  const provenance = {
    schema: PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,
    version: PROJECT_GRAPH_ADAPTER_VERSION,
    readOnly: true,
    scope: {
      projects: validated.projects.length,
      workspaces: validated.workspaces.length,
      repositories: validated.repositories.length,
      excludedProjects: validated.excluded.projects,
      excludedWorkspaces: validated.excluded.workspaces,
      excludedRepositories: validated.excluded.repositories,
    },
    observations: {
      supplied: collected.stats.supplied,
      authorized: collected.stats.authorized,
      excluded: collected.stats.excluded,
      withPackageJson: suppliedWithPackageJson,
      missingManifest,
      invalidManifest,
      projectsWithoutObservation,
    },
    mapped: {
      nodes: built.nodes.length,
      edges: built.edges.length,
      projects: validated.projects.length,
      workspaces: validated.workspaces.length,
      repositories: validated.repositories.length,
      manifestNodes: built.counts.manifestNodes,
      packageNodes: built.counts.packageNodes,
      contractNodes: built.counts.contractNodes,
      packageDependencyEdges: built.counts.packageDependencyEdges,
      contractConsumptionEdges: built.counts.contractConsumptionEdges,
    },
    omitted: {
      dependencyNames: omitted.dependencyNames,
      dependencyEntries: omitted.dependencyEntries,
      packageVersions: omitted.packageVersions,
      contracts: omitted.contracts,
      consumptions: omitted.consumptions,
      selfDependencies: omitted.selfDependencies,
      duplicateDependencyDeclarations: omitted.duplicateDependencyDeclarations,
      unresolvedConsumptions: omitted.unresolvedConsumptions,
      conflictingConsumptions: omitted.conflictingConsumptions,
      ambiguousPackageNames: omitted.ambiguousPackageNames,
      packageNameMissing: omitted.packageNameMissing,
    },
    notes,
  };

  return deepFreeze({
    schema: PROJECT_GRAPH_ADAPTER_INPUT_SCHEMA,
    version: PROJECT_GRAPH_ADAPTER_VERSION,
    readOnly: true,
    input,
    provenance,
    limitations: PROJECT_GRAPH_ADAPTER_LIMITATIONS,
  });
}

// ---------------------------------------------------------------------------
// Bundle / evaluate entry points
// ---------------------------------------------------------------------------

/**
 * Map sources + observations and build the authorized graph with the core.
 * Options pass through unchanged: `{ now | clock, staleAfterDays?, policy? }`.
 * The core enforces the injected clock (missing_clock when neither is given).
 */
export function buildProjectGraphBundle(sources, observations, options = {}) {
  const mapped = mapProjectGraphInput(sources, observations);
  const graph = buildProjectDependencyGraph(mapped.input, options);
  return deepFreeze({
    schema: PROJECT_GRAPH_ADAPTER_SCHEMA,
    version: PROJECT_GRAPH_ADAPTER_VERSION,
    readOnly: true,
    graph,
    provenance: mapped.provenance,
    provenanceDigest: digestProjectGraphProvenance(mapped.provenance),
    limitations: mapped.limitations,
  });
}

/**
 * Map + build + assess a contract change with the core evaluator. Returns a
 * frozen bundle with the graph, the change-impact DTO, provenance and limits.
 * Nothing is executed: the impact DTO is a descriptor (automatic:false).
 */
export function assessProjectGraphChangeBundle(sources, observations, change, options = {}) {
  const mapped = mapProjectGraphInput(sources, observations);
  const graph = buildProjectDependencyGraph(mapped.input, options);
  const impact = assessProjectDependencyGraphChange(graph, change, options);
  return deepFreeze({
    schema: PROJECT_GRAPH_ADAPTER_CHANGE_SCHEMA,
    version: PROJECT_GRAPH_ADAPTER_VERSION,
    readOnly: true,
    graph,
    impact,
    provenance: mapped.provenance,
    provenanceDigest: digestProjectGraphProvenance(mapped.provenance),
    limitations: mapped.limitations,
  });
}

function assertDbPath(dbPath) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    fail('project_graph/invalid_db_path', 'dbPath must be a non-empty string');
  }
}

function openReadOnly(dbPath) {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    throw new ProjectGraphAdapterError(
      'project_graph/sqlite_open_failed',
      `could not open database read-only: ${error?.message ?? error}`,
      sqliteErrorOptions(error),
    );
  }
}

function closeQuietly(db) {
  try { db.close(); } catch { /* already closed */ }
}

/**
 * SQLite convenience entry: open read-only, load authorized sources, map and
 * build the graph, close in finally. Never writes; the database bytes and
 * journal mode are left untouched by this call.
 */
export function buildProjectGraphFromSqlite(dbPath, scope, observations, options = {}) {
  assertDbPath(dbPath);
  const db = openReadOnly(dbPath);
  try {
    const sources = loadProjectGraphSources(db, scope);
    return buildProjectGraphBundle(sources, observations, options);
  } finally {
    closeQuietly(db);
  }
}

/**
 * SQLite convenience entry: open read-only, load authorized sources, map, build
 * and assess a contract change, close in finally. Never writes or executes.
 */
export function assessProjectGraphChangeFromSqlite(dbPath, scope, observations, change, options = {}) {
  assertDbPath(dbPath);
  const db = openReadOnly(dbPath);
  try {
    const sources = loadProjectGraphSources(db, scope);
    return assessProjectGraphChangeBundle(sources, observations, change, options);
  } finally {
    closeQuietly(db);
  }
}

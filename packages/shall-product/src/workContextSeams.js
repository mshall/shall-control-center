/**
 * V9–V10 section 0.3 — pure, versioned work-context reference seams.
 *
 * Scope (minimum compatible seam only — no V9 feature):
 *   - stable IDs / round-trippable refs for portfolio (optional) plus the
 *     workspace, project, repository, service, artifact, dataset, model,
 *     experiment, simulation, worker, deployment and evidence kinds;
 *   - a versioned context bundle that carries tenant/workspace scope,
 *     ownership, visibility, authorization reference, classification,
 *     permittedRegion, provenance, version/revision, costReservationId,
 *     runId/attempt and auditCorrelationId;
 *   - append-only context lineage with immutable operation IDs;
 *   - deterministic digest + v0 → v1 compatibility migration so existing
 *     standalone workspaces (no portfolio) remain valid.
 *
 * Hard boundaries of this module:
 *   - Pure: no filesystem, network, clock, process or randomness access.
 *     The only dependency is deterministic SHA-256 hashing.
 *   - It never grants access. `authorization` is only a reference to an
 *     authorization decision made elsewhere. Ownership is descriptive
 *     metadata and is never accepted as authorization. Visibility is only a
 *     recorded audience label and never an access grant. A portfolio link is
 *     an explicit, optional label only: it cannot carry repository, credential,
 *     memory, model, dataset or role grants.
 *   - It implements no portfolio create/edit/archive, membership management,
 *     scheduler, worker capability profile, data/ML/simulation feature, route,
 *     UI or schema migration. Those V9 features stay deferred.
 *   - Every returned context/ref is deeply frozen and every input is left
 *     untouched. Unknown fields at any level fail closed.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §15 (V9.0–V10.0 final
 *   scope and feature freeze), §17 (device enrollment scope reminder: no early
 *   V9.4 implementation), PF-01 / PF-02 / DE-01 / ML-01 / CP-01 seams.
 *   docs/implementation/workstreams/v10-v9-compatible-context-seams.md
 *
 * @typedef {'portfolio'|'workspace'|'project'|'repository'|'service'|'artifact'|'dataset'|'model'|'experiment'|'simulation'|'worker'|'deployment'|'evidence'} WorkRefKind
 * @typedef {{ kind: WorkRefKind, id: string }} WorkRef
 * @typedef {{ ownerType: 'principal'|'organization'|'tenant', ownerId: string }} Ownership
 * @typedef {{ scope: 'private'|'workspace'|'tenant' }} Visibility
 * @typedef {{ principalId: string, tenantId: string, basis: 'session'|'explicit-grant'|'service-principal'|'legacy-claim', decisionRef: string }} AuthorizationRef
 * @typedef {{ origin: 'user'|'agent'|'system'|'import'|'legacy-import', sourceRef: string, recordedBy?: string, recordedAt?: string }} Provenance
 * @typedef {{ explicit: true, linkedByPrincipalId: string, linkedByOperationId: string }} PortfolioLink
 * @typedef {{ operationId: string, parentOperationId: string|null }} LineageEntry
 * @typedef {Object} WorkContext
 * @property {'shall.workContext.v1'} schema
 * @property {1} schemaVersion
 * @property {string} tenantId
 * @property {WorkRef} workspace
 * @property {WorkRef|null} portfolio
 * @property {PortfolioLink|null} portfolioLink
 * @property {Ownership} ownership
 * @property {Visibility} visibility
 * @property {AuthorizationRef} authorization
 * @property {'public'|'internal'|'confidential'|'highly_confidential'|'unknown'} classification
 * @property {string} permittedRegion
 * @property {Provenance} provenance
 * @property {number} version
 * @property {string} revision
 * @property {string|null} costReservationId
 * @property {string|null} runId
 * @property {number|null} attempt
 * @property {string} auditCorrelationId
 * @property {string} operationId
 * @property {LineageEntry[]} lineage
 */

import { createHash } from 'node:crypto';

/** Module/family identity for this pure seam. */
export const WORK_CONTEXT_SEAMS_SCHEMA = 'shall.workContextSeams.v1';
/** Current serialized work-context schema id. */
export const WORK_CONTEXT_SCHEMA = 'shall.workContext.v1';
/** Current serialized work-context schema version. */
export const WORK_CONTEXT_SCHEMA_VERSION = 1;
/** Pre-portfolio standalone workspace-context schema id (migration input). */
export const LEGACY_WORK_CONTEXT_SCHEMA = 'shall.workspaceContext.v0';
/** Pre-portfolio standalone workspace-context schema version. */
export const LEGACY_WORK_CONTEXT_SCHEMA_VERSION = 0;
/** Schema versions this module can read (via validate or migrate). */
export const SUPPORTED_WORK_CONTEXT_SCHEMA_VERSIONS = Object.freeze([0, 1]);
export const WORK_CONTEXT_DIGEST_ALGORITHM = 'sha256';

/**
 * Stable reference kinds. `portfolio` is optional: existing workspaces are
 * standalone (portfolio === null) unless an explicit link is recorded.
 */
export const WORK_REF_KINDS = Object.freeze([
  'portfolio',
  'workspace',
  'project',
  'repository',
  'service',
  'artifact',
  'dataset',
  'model',
  'experiment',
  'simulation',
  'worker',
  'deployment',
  'evidence',
]);

/** Kinds that are optional in a context (standalone remains the default). */
export const WORK_REF_OPTIONAL_KINDS = Object.freeze(['portfolio']);

/** Deterministic ID prefixes; the stable ID is `<prefix>_<24 hex>`. */
export const WORK_REF_PREFIXES = Object.freeze({
  portfolio: 'pf',
  workspace: 'ws',
  project: 'prj',
  repository: 'repo',
  service: 'svc',
  artifact: 'art',
  dataset: 'ds',
  model: 'mdl',
  experiment: 'exp',
  simulation: 'sim',
  worker: 'wrk',
  deployment: 'dep',
  evidence: 'evd',
});

/** Sensitivity classifications, aligned with shall.egressPolicy v1. */
export const WORK_CONTEXT_CLASSIFICATIONS = Object.freeze([
  'public',
  'internal',
  'confidential',
  'highly_confidential',
  'unknown',
]);

/** Visibility audience labels. These are labels only, never access grants. */
export const WORK_CONTEXT_VISIBILITY_SCOPES = Object.freeze(['private', 'workspace', 'tenant']);

/**
 * Authorization reference bases. `legacy-claim` is only produced by v0
 * migration and preserves a legacy recorded principal without upgrading it to
 * a verified authorization decision. This module checks none of these bases
 * and grants no access for any of them.
 */
export const WORK_CONTEXT_AUTHORIZATION_BASES = Object.freeze([
  'session',
  'explicit-grant',
  'service-principal',
  'legacy-claim',
]);

export const WORK_CONTEXT_OWNERSHIP_TYPES = Object.freeze(['principal', 'organization', 'tenant']);
export const WORK_CONTEXT_PROVENANCE_ORIGINS = Object.freeze([
  'user',
  'agent',
  'system',
  'import',
  'legacy-import',
]);

/**
 * Keys that a portfolio link may never carry: membership/linkage must not
 * imply repository, credential, memory (or model/dataset/role) access.
 */
export const WORK_CONTEXT_PORTFOLIO_ACCESS_KEYS = Object.freeze([
  'access',
  'accessGrants',
  'credential',
  'credentialAccess',
  'credentials',
  'grant',
  'grants',
  'memory',
  'memoryAccess',
  'memoryScopes',
  'modelAccess',
  'permissions',
  'permission',
  'repositories',
  'repositoryAccess',
  'repositoryIds',
  'roles',
  'scopes',
]);

/** Fields a caller may change while propagating a context to a child operation. */
export const WORK_CONTEXT_PROPAGATION_FIELDS = Object.freeze([
  'authorization',
  'classification',
  'permittedRegion',
  'provenance',
  'version',
  'revision',
  'costReservationId',
  'runId',
  'attempt',
  'auditCorrelationId',
]);

export class WorkContextSeamError extends Error {
  constructor(code, message, path = null, details = {}) {
    super(message || code);
    this.name = 'WorkContextSeamError';
    this.code = code;
    this.path = path;
    this.details = details;
  }
}

const fail = (code, message, path = null, details = {}) => {
  throw new WorkContextSeamError(code, message, path, details);
};

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const joinPath = (base, key) => (base ? `${base}.${key}` : key);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const REGION_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

// ---------------------------------------------------------------------------
// Small validation / canonicalization helpers
// ---------------------------------------------------------------------------

function requireText(value, path, max = 200) {
  if (value === undefined || value === null) {
    fail('WORK_CONTEXT_REQUIRED_FIELD', `${path} is required`, path);
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > max ||
    value !== value.trim() ||
    CONTROL_CHARACTERS.test(value)
  ) {
    fail(
      'WORK_CONTEXT_INVALID_FIELD',
      `${path} must be non-empty text of at most ${max} characters without control characters or surrounding whitespace`,
      path,
    );
  }
  return value;
}

function optionalText(value, path, max = 200) {
  if (value === undefined || value === null) return null;
  return requireText(value, path, max);
}

function requireEnum(value, allowed, path) {
  if (value === undefined || value === null) {
    fail('WORK_CONTEXT_REQUIRED_FIELD', `${path} is required`, path);
  }
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail('WORK_CONTEXT_INVALID_FIELD', `${path} must be one of: ${allowed.join(', ')}`, path);
  }
  return value;
}

function requirePositiveInteger(value, path) {
  if (value === undefined || value === null) {
    fail('WORK_CONTEXT_REQUIRED_FIELD', `${path} is required`, path);
  }
  if (!Number.isInteger(value) || value < 1) {
    fail('WORK_CONTEXT_INVALID_FIELD', `${path} must be an integer >= 1`, path);
  }
  return value;
}

function assertAllowedKeys(object, allowed, path) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      fail(
        'WORK_CONTEXT_UNKNOWN_FIELD',
        `unknown field "${key}"${path ? ` at ${path}` : ''}`,
        joinPath(path, key),
        { field: key },
      );
    }
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/** Deterministic JSON: object keys sorted, arrays in order. */
function canonicalJson(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('WORK_CONTEXT_INVALID_FIELD', 'non-finite numbers are not canonical');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail('WORK_CONTEXT_INVALID_FIELD', `value of type ${type} is not canonical JSON`);
}

// ---------------------------------------------------------------------------
// Stable IDs and references
// ---------------------------------------------------------------------------

function assertWorkRefKind(kind, path = 'kind') {
  if (typeof kind !== 'string' || !hasOwn(WORK_REF_PREFIXES, kind)) {
    fail(
      'WORK_CONTEXT_INVALID_WORK_REF_KIND',
      `${path} must be one of: ${WORK_REF_KINDS.join(', ')}`,
      path,
    );
  }
  return kind;
}

/**
 * Build a frozen typed reference `{ kind, id }`. The ID is opaque: existing
 * workspace IDs (for example `w_shall_legacy`) are accepted unchanged.
 * @param {WorkRefKind} kind
 * @param {string} id
 * @returns {WorkRef}
 */
export function makeWorkRef(kind, id) {
  assertWorkRefKind(kind);
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 200 ||
    id !== id.trim() ||
    CONTROL_CHARACTERS.test(id)
  ) {
    fail(
      'WORK_CONTEXT_INVALID_WORK_REF',
      'id must be non-empty text of at most 200 characters without control characters or surrounding whitespace',
      'id',
    );
  }
  return Object.freeze({ kind, id });
}

function normalizeWorkRef(value, path, expectedKind = null) {
  if (!isPlainObject(value)) {
    fail('WORK_CONTEXT_INVALID_WORK_REF', `${path} must be an object like { kind, id }`, path);
  }
  assertAllowedKeys(value, new Set(['kind', 'id']), path);
  const kind = assertWorkRefKind(value.kind, joinPath(path, 'kind'));
  if (expectedKind !== null && kind !== expectedKind) {
    fail(
      'WORK_CONTEXT_INVALID_WORK_REF',
      `${path}.kind must be "${expectedKind}"`,
      joinPath(path, 'kind'),
      { expected: expectedKind, actual: kind },
    );
  }
  return makeWorkRef(kind, requireText(value.id, joinPath(path, 'id')));
}

/**
 * Deterministic stable ID for a kind + caller-supplied natural key.
 * Same (kind, key) always yields the same ID; the key is trimmed before hashing.
 * @param {WorkRefKind} kind
 * @param {string} naturalKey
 * @returns {string}
 */
export function stableWorkId(kind, naturalKey) {
  assertWorkRefKind(kind);
  if (typeof naturalKey !== 'string' || CONTROL_CHARACTERS.test(naturalKey)) {
    fail('WORK_CONTEXT_INVALID_WORK_REF', 'naturalKey must be text without control characters', 'naturalKey');
  }
  const key = naturalKey.trim();
  if (key.length === 0 || key.length > 500) {
    fail('WORK_CONTEXT_INVALID_WORK_REF', 'naturalKey must be non-empty text of at most 500 characters', 'naturalKey');
  }
  const digest = createHash('sha256').update(`${kind}\u0000${key}`, 'utf8').digest('hex');
  return `${WORK_REF_PREFIXES[kind]}_${digest.slice(0, 24)}`;
}

/**
 * Canonical textual form: `<kind>:<encodeURIComponent(id)>`.
 * @param {WorkRef} ref
 * @returns {string}
 */
export function formatWorkRef(ref) {
  const normalized = normalizeWorkRef(ref, 'ref');
  return `${normalized.kind}:${encodeURIComponent(normalized.id)}`;
}

/**
 * Parse the canonical textual reference form back to a frozen typed ref.
 * @param {string} text
 * @returns {WorkRef}
 */
export function parseWorkRef(text) {
  if (typeof text !== 'string') {
    fail('WORK_CONTEXT_INVALID_WORK_REF', 'ref text must be a string', 'ref');
  }
  const separator = text.indexOf(':');
  if (separator <= 0 || separator === text.length - 1) {
    fail('WORK_CONTEXT_INVALID_WORK_REF', 'ref text must look like "<kind>:<encoded id>"', 'ref');
  }
  const kind = text.slice(0, separator);
  assertWorkRefKind(kind, 'ref');
  let id;
  try {
    id = decodeURIComponent(text.slice(separator + 1));
  } catch {
    fail('WORK_CONTEXT_INVALID_WORK_REF', 'ref text has malformed percent-encoding', 'ref');
  }
  const ref = makeWorkRef(kind, id);
  if (formatWorkRef(ref) !== text) {
    fail('WORK_CONTEXT_INVALID_WORK_REF', 'ref text is not in canonical form', 'ref');
  }
  return ref;
}

/** Stable textual key for equality/dedupe; identical to formatWorkRef. */
export function workRefKey(ref) {
  return formatWorkRef(ref);
}

export function sameWorkRef(left, right) {
  const a = normalizeWorkRef(left, 'left');
  const b = normalizeWorkRef(right, 'right');
  return a.kind === b.kind && a.id === b.id;
}

// ---------------------------------------------------------------------------
// Context field normalization
// ---------------------------------------------------------------------------

const CURRENT_CONTEXT_KEYS = new Set([
  'schema',
  'schemaVersion',
  'tenantId',
  'workspace',
  'portfolio',
  'portfolioLink',
  'ownership',
  'visibility',
  'authorization',
  'classification',
  'permittedRegion',
  'provenance',
  'version',
  'revision',
  'costReservationId',
  'runId',
  'attempt',
  'auditCorrelationId',
  'operationId',
  'lineage',
]);

const OWNERSHIP_KEYS = new Set(['ownerType', 'ownerId']);
const VISIBILITY_KEYS = new Set(['scope']);
const AUTHORIZATION_KEYS = new Set(['principalId', 'tenantId', 'basis', 'decisionRef']);
const PROVENANCE_KEYS = new Set(['origin', 'sourceRef', 'recordedBy', 'recordedAt']);
const PORTFOLIO_LINK_KEYS = new Set(['explicit', 'linkedByPrincipalId', 'linkedByOperationId']);
const LINEAGE_ENTRY_KEYS = new Set(['operationId', 'parentOperationId']);
const OWNERSHIP_CLAIM_KEYS = new Set([
  'ownerId',
  'ownerType',
  'owner',
  'owners',
  'isOwner',
  'ownership',
  'ownedBy',
]);
const PORTFOLIO_ACCESS_KEY_SET = new Set(
  WORK_CONTEXT_PORTFOLIO_ACCESS_KEYS.map((key) => key.toLowerCase()),
);
const PORTFOLIO_TOP_LEVEL_ACCESS_KEYS = new Set([
  'portfolioMembership',
  'portfolioMemberships',
  'portfolioGrants',
  'portfolioAccess',
  'portfolioPermissions',
]);

function normalizeOwnership(value, path) {
  if (!isPlainObject(value)) {
    fail('WORK_CONTEXT_INVALID_FIELD', `${path} must be an object like { ownerType, ownerId }`, path);
  }
  assertAllowedKeys(value, OWNERSHIP_KEYS, path);
  return Object.freeze({
    ownerType: requireEnum(value.ownerType, WORK_CONTEXT_OWNERSHIP_TYPES, joinPath(path, 'ownerType')),
    ownerId: requireText(value.ownerId, joinPath(path, 'ownerId')),
  });
}

function normalizeVisibility(value, path) {
  if (!isPlainObject(value)) {
    fail('WORK_CONTEXT_INVALID_FIELD', `${path} must be an object like { scope }`, path);
  }
  assertAllowedKeys(value, VISIBILITY_KEYS, path);
  return Object.freeze({
    scope: requireEnum(value.scope, WORK_CONTEXT_VISIBILITY_SCOPES, joinPath(path, 'scope')),
  });
}

function normalizeAuthorization(value, path, tenantId) {
  if (!isPlainObject(value)) {
    fail(
      'WORK_CONTEXT_INVALID_FIELD',
      `${path} must be an object describing the already-decided authorization reference`,
      path,
    );
  }
  for (const key of Object.keys(value)) {
    if (OWNERSHIP_CLAIM_KEYS.has(key)) {
      fail(
        'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
        `ownership field "${key}" cannot stand in for authorization`,
        joinPath(path, key),
        { field: key },
      );
    }
  }
  assertAllowedKeys(value, AUTHORIZATION_KEYS, path);
  if (value.basis === 'ownership' || value.basis === 'owner') {
    fail(
      'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
      'ownership is never an authorization basis',
      joinPath(path, 'basis'),
    );
  }
  const principalId = requireText(value.principalId, joinPath(path, 'principalId'));
  const authorizationTenantId = requireText(value.tenantId, joinPath(path, 'tenantId'));
  if (authorizationTenantId !== tenantId) {
    fail(
      'WORK_CONTEXT_TENANT_MISMATCH',
      `${path}.tenantId must equal the context tenantId`,
      joinPath(path, 'tenantId'),
      { expected: tenantId, actual: authorizationTenantId },
    );
  }
  const basis = requireEnum(value.basis, WORK_CONTEXT_AUTHORIZATION_BASES, joinPath(path, 'basis'));
  const decisionRef = requireText(value.decisionRef, joinPath(path, 'decisionRef'), 300);
  if (/^ownership:/i.test(decisionRef)) {
    fail(
      'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
      'an authorization decisionRef may not point at ownership',
      joinPath(path, 'decisionRef'),
    );
  }
  return Object.freeze({ principalId, tenantId: authorizationTenantId, basis, decisionRef });
}

function normalizeProvenance(value, path) {
  if (!isPlainObject(value)) {
    fail('WORK_CONTEXT_INVALID_FIELD', `${path} must be a provenance object`, path);
  }
  assertAllowedKeys(value, PROVENANCE_KEYS, path);
  const origin = requireEnum(value.origin, WORK_CONTEXT_PROVENANCE_ORIGINS, joinPath(path, 'origin'));
  const sourceRef = requireText(value.sourceRef, joinPath(path, 'sourceRef'), 300);
  const result = { origin, sourceRef };
  if (hasOwn(value, 'recordedBy') && value.recordedBy !== undefined) {
    result.recordedBy = requireText(value.recordedBy, joinPath(path, 'recordedBy'));
  }
  if (hasOwn(value, 'recordedAt') && value.recordedAt !== undefined) {
    const recordedAt = requireText(value.recordedAt, joinPath(path, 'recordedAt'), 40);
    if (!ISO_UTC.test(recordedAt) || Number.isNaN(Date.parse(recordedAt))) {
      fail(
        'WORK_CONTEXT_INVALID_FIELD',
        `${path}.recordedAt must be an ISO-8601 UTC timestamp`,
        joinPath(path, 'recordedAt'),
      );
    }
    result.recordedAt = recordedAt;
  }
  return Object.freeze(result);
}

function normalizePermittedRegion(value, path) {
  const raw = requireText(value, path, 64);
  const normalized = raw.toLowerCase();
  if (!REGION_PATTERN.test(normalized)) {
    fail(
      'WORK_CONTEXT_INVALID_FIELD',
      `${path} must be a region label like "ae", "eu" or "unrestricted"`,
      path,
    );
  }
  return normalized;
}

function normalizeLineage(value, operationId) {
  if (!Array.isArray(value) || value.length === 0) {
    fail('WORK_CONTEXT_LINEAGE_INVALID', 'lineage must be a non-empty array', 'lineage');
  }
  const seen = new Set();
  const entries = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    const path = `lineage[${index}]`;
    if (!isPlainObject(entry)) {
      fail('WORK_CONTEXT_LINEAGE_INVALID', `${path} must be an object`, path);
    }
    assertAllowedKeys(entry, LINEAGE_ENTRY_KEYS, path);
    const entryOperationId = requireText(entry.operationId, joinPath(path, 'operationId'));
    if (seen.has(entryOperationId)) {
      fail(
        'WORK_CONTEXT_LINEAGE_INVALID',
        `operationId "${entryOperationId}" appears more than once in lineage`,
        joinPath(path, 'operationId'),
      );
    }
    if (index === 0) {
      if (entry.parentOperationId !== null) {
        fail(
          'WORK_CONTEXT_LINEAGE_INVALID',
          'the first lineage entry must have parentOperationId === null',
          joinPath(path, 'parentOperationId'),
        );
      }
    } else if (entry.parentOperationId !== entries[index - 1].operationId) {
      fail(
        'WORK_CONTEXT_LINEAGE_INVALID',
        'each lineage entry must name the previous entry as parentOperationId',
        joinPath(path, 'parentOperationId'),
      );
    }
    seen.add(entryOperationId);
    entries.push(Object.freeze({
      operationId: entryOperationId,
      parentOperationId: index === 0 ? null : entry.parentOperationId,
    }));
  }
  if (entries[entries.length - 1].operationId !== operationId) {
    fail(
      'WORK_CONTEXT_LINEAGE_INVALID',
      'context operationId must equal the tip of the lineage',
      'operationId',
    );
  }
  return Object.freeze(entries);
}

function normalizePortfolioLink(value, portfolio, lineage) {
  if (portfolio === null) {
    if (value !== undefined && value !== null) {
      fail(
        'WORK_CONTEXT_PORTFOLIO_LINK_WITHOUT_PORTFOLIO',
        'portfolioLink requires an explicit portfolio reference',
        'portfolioLink',
      );
    }
    return null;
  }
  const path = 'portfolioLink';
  if (!isPlainObject(value)) {
    fail(
      'WORK_CONTEXT_PORTFOLIO_LINK_REQUIRED',
      'a portfolio reference requires an explicit portfolioLink',
      path,
    );
  }
  for (const key of Object.keys(value)) {
    if (PORTFOLIO_ACCESS_KEY_SET.has(key.toLowerCase())) {
      fail(
        'WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED',
        `portfolio links cannot carry "${key}": portfolio membership never grants repository, credential, memory, model or dataset access`,
        joinPath(path, key),
        { field: key },
      );
    }
  }
  assertAllowedKeys(value, PORTFOLIO_LINK_KEYS, path);
  if (value.explicit !== true) {
    fail(
      'WORK_CONTEXT_PORTFOLIO_LINK_NOT_EXPLICIT',
      'portfolioLink.explicit must be true; portfolios are opt-in only',
      joinPath(path, 'explicit'),
    );
  }
  const linkedByPrincipalId = requireText(value.linkedByPrincipalId, joinPath(path, 'linkedByPrincipalId'));
  const linkedByOperationId = requireText(value.linkedByOperationId, joinPath(path, 'linkedByOperationId'));
  if (!lineage.some((entry) => entry.operationId === linkedByOperationId)) {
    fail(
      'WORK_CONTEXT_PORTFOLIO_LINK_INVALID',
      'portfolioLink.linkedByOperationId must be an operation recorded in the lineage',
      joinPath(path, 'linkedByOperationId'),
    );
  }
  return Object.freeze({ explicit: true, linkedByPrincipalId, linkedByOperationId });
}

function normalizeCurrentContext(input, { schemaRequired }) {
  if (!isPlainObject(input)) {
    fail('WORK_CONTEXT_INVALID_FIELD', 'work context must be an object', null);
  }
  for (const key of Object.keys(input)) {
    if (PORTFOLIO_TOP_LEVEL_ACCESS_KEYS.has(key)) {
      fail(
        'WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED',
        `"${key}" is not allowed: portfolio membership never grants repository, credential or memory access`,
        key,
        { field: key },
      );
    }
  }
  assertAllowedKeys(input, CURRENT_CONTEXT_KEYS, '');

  if (schemaRequired) {
    if (input.schema !== WORK_CONTEXT_SCHEMA || input.schemaVersion !== WORK_CONTEXT_SCHEMA_VERSION) {
      fail(
        'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
        `work context must declare schema "${WORK_CONTEXT_SCHEMA}" version ${WORK_CONTEXT_SCHEMA_VERSION}`,
        'schema',
      );
    }
  } else {
    if (hasOwn(input, 'schema') && input.schema !== WORK_CONTEXT_SCHEMA) {
      fail(
        'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
        `work context schema must be "${WORK_CONTEXT_SCHEMA}"`,
        'schema',
      );
    }
    if (hasOwn(input, 'schemaVersion') && input.schemaVersion !== WORK_CONTEXT_SCHEMA_VERSION) {
      fail(
        'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
        `work context schemaVersion must be ${WORK_CONTEXT_SCHEMA_VERSION}`,
        'schemaVersion',
      );
    }
  }

  const required = [
    'tenantId',
    'workspace',
    'ownership',
    'visibility',
    'authorization',
    'classification',
    'permittedRegion',
    'provenance',
    'version',
    'revision',
    'auditCorrelationId',
    'operationId',
  ];
  for (const field of required) {
    if (input[field] === undefined || input[field] === null) {
      fail('WORK_CONTEXT_REQUIRED_FIELD', `${field} is required`, field);
    }
  }

  const tenantId = requireText(input.tenantId, 'tenantId');
  const workspace = normalizeWorkRef(input.workspace, 'workspace', 'workspace');
  const portfolio = input.portfolio === undefined || input.portfolio === null
    ? null
    : normalizeWorkRef(input.portfolio, 'portfolio', 'portfolio');
  const operationId = requireText(input.operationId, 'operationId');
  const lineage = input.lineage === undefined || input.lineage === null
    ? Object.freeze([Object.freeze({ operationId, parentOperationId: null })])
    : normalizeLineage(input.lineage, operationId);
  const portfolioLink = normalizePortfolioLink(input.portfolioLink, portfolio, lineage);
  const ownership = normalizeOwnership(input.ownership, 'ownership');
  const visibility = normalizeVisibility(input.visibility, 'visibility');
  const authorization = normalizeAuthorization(input.authorization, 'authorization', tenantId);
  const classification = requireEnum(input.classification, WORK_CONTEXT_CLASSIFICATIONS, 'classification');
  const permittedRegion = normalizePermittedRegion(input.permittedRegion, 'permittedRegion');
  const provenance = normalizeProvenance(input.provenance, 'provenance');
  const version = requirePositiveInteger(input.version, 'version');
  const revision = requireText(input.revision, 'revision');
  const costReservationId = optionalText(input.costReservationId, 'costReservationId');
  const runId = optionalText(input.runId, 'runId');
  let attempt = null;
  if (input.attempt !== undefined && input.attempt !== null) {
    if (!Number.isInteger(input.attempt) || input.attempt < 1) {
      fail('WORK_CONTEXT_INVALID_FIELD', 'attempt must be an integer >= 1 or null', 'attempt');
    }
    attempt = input.attempt;
  }
  const auditCorrelationId = requireText(input.auditCorrelationId, 'auditCorrelationId');

  return deepFreeze({
    schema: WORK_CONTEXT_SCHEMA,
    schemaVersion: WORK_CONTEXT_SCHEMA_VERSION,
    tenantId,
    workspace,
    portfolio,
    portfolioLink,
    ownership,
    visibility,
    authorization,
    classification,
    permittedRegion,
    provenance,
    version,
    revision,
    costReservationId,
    runId,
    attempt,
    auditCorrelationId,
    operationId,
    lineage,
  });
}

/**
 * Create a canonical frozen v1 work context (genesis lineage unless a valid
 * lineage is supplied). `portfolio` is optional — omitted means standalone.
 * @param {Partial<WorkContext> & { tenantId: string, workspace: WorkRef, ownership: Ownership, visibility: Visibility, authorization: AuthorizationRef, classification: string, permittedRegion: string, provenance: Provenance, version: number, revision: string, auditCorrelationId: string, operationId: string }} input
 * @returns {WorkContext}
 */
export function createWorkContext(input) {
  return normalizeCurrentContext(input, { schemaRequired: false });
}

/**
 * Strictly validate a v1 work context and return its normalized frozen form.
 * Unknown fields, cross-tenant authorization, ownership-as-authorization and
 * broken lineage all fail closed with a coded WorkContextSeamError.
 * @param {WorkContext} context
 * @returns {WorkContext}
 */
export function validateWorkContext(context) {
  return normalizeCurrentContext(context, { schemaRequired: true });
}

/**
 * Deterministic canonical JSON for a validated context.
 * @param {WorkContext} context
 * @returns {string}
 */
export function canonicalWorkContextJson(context) {
  return canonicalJson(validateWorkContext(context));
}

/**
 * SHA-256 hex digest over the canonical normalized context.
 * @param {WorkContext} context
 * @returns {string}
 */
export function digestWorkContext(context) {
  const normalized = validateWorkContext(context);
  return createHash('sha256').update(canonicalJson(normalized), 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// v0 compatibility migration (standalone workspace contexts, no portfolio)
// ---------------------------------------------------------------------------

const LEGACY_CONTEXT_KEYS = new Set([
  'schema',
  'schemaVersion',
  'tenantId',
  'workspaceId',
  'ownerId',
  'principalId',
  'visibility',
  'classification',
  'permittedRegion',
  'provenance',
  'version',
  'revision',
  'costReservationId',
  'runId',
  'attempt',
  'auditCorrelationId',
  'operationId',
]);

function migrateLegacyWorkContext(input) {
  assertAllowedKeys(input, LEGACY_CONTEXT_KEYS, '');
  if (hasOwn(input, 'schema') && input.schema !== LEGACY_WORK_CONTEXT_SCHEMA) {
    fail(
      'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
      `legacy work context schema must be "${LEGACY_WORK_CONTEXT_SCHEMA}"`,
      'schema',
    );
  }
  if (hasOwn(input, 'schemaVersion') && input.schemaVersion !== LEGACY_WORK_CONTEXT_SCHEMA_VERSION) {
    fail(
      'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
      `legacy work context schemaVersion must be ${LEGACY_WORK_CONTEXT_SCHEMA_VERSION}`,
      'schemaVersion',
    );
  }
  const tenantId = requireText(input.tenantId, 'tenantId');
  const workspaceId = requireText(input.workspaceId, 'workspaceId');
  const ownerId = requireText(input.ownerId, 'ownerId');
  if (input.principalId === undefined || input.principalId === null) {
    fail(
      'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
      'a legacy standalone context must record a separate principalId; ownerId cannot become authorization',
      'principalId',
    );
  }
  const principalId = requireText(input.principalId, 'principalId');
  const visibility = requireEnum(input.visibility, WORK_CONTEXT_VISIBILITY_SCOPES, 'visibility');
  const classification = input.classification === undefined || input.classification === null
    ? 'internal'
    : requireEnum(input.classification, WORK_CONTEXT_CLASSIFICATIONS, 'classification');
  const permittedRegion = input.permittedRegion === undefined || input.permittedRegion === null
    ? 'unrestricted'
    : normalizePermittedRegion(input.permittedRegion, 'permittedRegion');
  const provenance = input.provenance === undefined || input.provenance === null
    ? Object.freeze({ origin: 'legacy-import', sourceRef: LEGACY_WORK_CONTEXT_SCHEMA })
    : normalizeProvenance(input.provenance, 'provenance');
  const version = input.version === undefined || input.version === null
    ? 1
    : requirePositiveInteger(input.version, 'version');
  const revision = input.revision === undefined || input.revision === null
    ? 'legacy-0'
    : requireText(input.revision, 'revision');
  const costReservationId = optionalText(input.costReservationId, 'costReservationId');
  const runId = optionalText(input.runId, 'runId');
  let attempt = null;
  if (input.attempt !== undefined && input.attempt !== null) {
    if (!Number.isInteger(input.attempt) || input.attempt < 1) {
      fail('WORK_CONTEXT_INVALID_FIELD', 'attempt must be an integer >= 1 or null', 'attempt');
    }
    attempt = input.attempt;
  }

  // Seed deterministic defaults from the stable, caller-provided payload only.
  const seed = createHash('sha256')
    .update(canonicalJson({
      tenantId,
      workspaceId,
      ownerId,
      principalId,
      visibility,
      classification,
      permittedRegion,
      provenance,
      version,
      revision,
      costReservationId,
      runId,
      attempt,
    }), 'utf8')
    .digest('hex');
  const defaultSuffix = seed.slice(0, 24);
  const operationId = input.operationId === undefined || input.operationId === null
    ? `legacy-op-${defaultSuffix}`
    : requireText(input.operationId, 'operationId');
  const auditCorrelationId = input.auditCorrelationId === undefined || input.auditCorrelationId === null
    ? `legacy-audit-${defaultSuffix}`
    : requireText(input.auditCorrelationId, 'auditCorrelationId');

  return validateWorkContext({
    schema: WORK_CONTEXT_SCHEMA,
    schemaVersion: WORK_CONTEXT_SCHEMA_VERSION,
    tenantId,
    workspace: { kind: 'workspace', id: workspaceId },
    portfolio: null,
    portfolioLink: null,
    ownership: { ownerType: 'principal', ownerId },
    visibility: { scope: visibility },
    authorization: {
      principalId,
      tenantId,
      basis: 'legacy-claim',
      decisionRef: 'legacy:workspaceContext/v0',
    },
    classification,
    permittedRegion,
    provenance,
    version,
    revision,
    costReservationId,
    runId,
    attempt,
    auditCorrelationId,
    operationId,
    lineage: [{ operationId, parentOperationId: null }],
  });
}

/**
 * Compatibility entry point: accepts a current v1 context (validated) or a
 * legacy v0 standalone workspace context (with or without its schema marker)
 * and returns the canonical v1 frozen context. Legacy contexts always migrate
 * to standalone (`portfolio: null`). Unknown versions/fields fail closed.
 * @param {WorkContext | Record<string, unknown>} input
 * @returns {WorkContext}
 */
export function migrateWorkContext(input) {
  if (!isPlainObject(input)) {
    fail('WORK_CONTEXT_INVALID_FIELD', 'work context must be an object', null);
  }
  if (input.schema === WORK_CONTEXT_SCHEMA && input.schemaVersion === WORK_CONTEXT_SCHEMA_VERSION) {
    return validateWorkContext(input);
  }
  const isLegacy = input.schema === LEGACY_WORK_CONTEXT_SCHEMA ||
    input.schemaVersion === LEGACY_WORK_CONTEXT_SCHEMA_VERSION ||
    (!hasOwn(input, 'schema') && !hasOwn(input, 'schemaVersion'));
  if (isLegacy) return migrateLegacyWorkContext(input);
  fail(
    'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
    `unsupported work context schema/version; supported versions: ${SUPPORTED_WORK_CONTEXT_SCHEMA_VERSIONS.join(', ')}`,
    'schemaVersion',
  );
}

// ---------------------------------------------------------------------------
// Propagation, explicit portfolio linking, scope and lineage checks
// ---------------------------------------------------------------------------

const IMMUTABLE_LINEAGE_FIELDS = Object.freeze([
  'schema',
  'schemaVersion',
  'tenantId',
  'workspace',
  'portfolio',
  'portfolioLink',
  'ownership',
  'visibility',
  'lineage',
]);

function assertScopeUnchanged(parent, merged) {
  if (parent.tenantId !== merged.tenantId) {
    fail(
      'WORK_CONTEXT_TENANT_MISMATCH',
      'cross-tenant context propagation is blocked',
      'tenantId',
      { expected: parent.tenantId, actual: merged.tenantId },
    );
  }
  if (!sameWorkRef(parent.workspace, merged.workspace)) {
    fail(
      'WORK_CONTEXT_WORKSPACE_MISMATCH',
      'context propagation cannot move to another workspace',
      'workspace',
    );
  }
}

/**
 * Propagate a context to a child operation. Returns a new frozen context;
 * the parent is never mutated. Allowed overrides are exactly
 * WORK_CONTEXT_PROPAGATION_FIELDS plus a fresh, unused `operationId`.
 * Tenant, workspace, ownership, visibility and portfolio are immutable within
 * a lineage (portfolio linking uses linkPortfolioToContext). `version`
 * defaults to parent.version + 1 and must strictly increase when supplied.
 * @param {WorkContext} context
 * @param {{ operationId: string } & Partial<Record<string, unknown>>} propagation
 * @returns {WorkContext}
 */
export function propagateWorkContext(context, propagation) {
  const parent = validateWorkContext(context);
  if (!isPlainObject(propagation)) {
    fail('WORK_CONTEXT_INVALID_FIELD', 'propagation must be an object', 'propagation');
  }
  for (const key of Object.keys(propagation)) {
    if (IMMUTABLE_LINEAGE_FIELDS.includes(key)) {
      const message = key === 'portfolio'
        ? 'portfolio cannot change through propagation; use linkPortfolioToContext()'
        : `${key} is immutable within a context lineage`;
      fail('WORK_CONTEXT_SCOPE_IMMUTABLE', message, key, { field: key });
    }
    if (key !== 'operationId' && !WORK_CONTEXT_PROPAGATION_FIELDS.includes(key)) {
      fail(
        'WORK_CONTEXT_UNKNOWN_FIELD',
        `unknown propagation field "${key}"`,
        key,
        { field: key },
      );
    }
  }
  if (propagation.operationId === undefined || propagation.operationId === null) {
    fail('WORK_CONTEXT_REQUIRED_FIELD', 'operationId is required for propagation', 'operationId');
  }
  const operationId = requireText(propagation.operationId, 'operationId');
  if (parent.lineage.some((entry) => entry.operationId === operationId)) {
    fail(
      'WORK_CONTEXT_OPERATION_REPLAYED',
      `operationId "${operationId}" already exists in this context lineage; operation IDs are immutable`,
      'operationId',
    );
  }
  const overrides = {};
  for (const field of WORK_CONTEXT_PROPAGATION_FIELDS) {
    if (hasOwn(propagation, field)) overrides[field] = propagation[field];
  }
  let version;
  if (hasOwn(propagation, 'version')) {
    if (!Number.isInteger(propagation.version) || propagation.version <= parent.version) {
      fail(
        'WORK_CONTEXT_VERSION_NOT_ADVANCED',
        'propagation must advance context.version beyond the parent version',
        'version',
      );
    }
    version = propagation.version;
  } else {
    version = parent.version + 1;
  }
  const merged = {
    ...parent,
    ...overrides,
    version,
    operationId,
    lineage: [...parent.lineage, { operationId, parentOperationId: parent.operationId }],
  };
  assertScopeUnchanged(parent, merged);
  return validateWorkContext(merged);
}

/**
 * Explicitly link a standalone workspace context to an optional portfolio.
 * This is the only way a portfolio link enters a lineage. The link is a label:
 * any repository/credential/memory/permission/role/grant-shaped field is
 * refused with WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED.
 * @param {WorkContext} context
 * @param {{ operationId: string, portfolio: WorkRef, linkedByPrincipalId: string } & Partial<Record<string, unknown>>} link
 * @returns {WorkContext}
 */
export function linkPortfolioToContext(context, link) {
  const parent = validateWorkContext(context);
  if (!isPlainObject(link)) {
    fail('WORK_CONTEXT_INVALID_FIELD', 'portfolio link must be an object', 'portfolioLink');
  }
  if (parent.portfolio !== null) {
    fail(
      'WORK_CONTEXT_PORTFOLIO_ALREADY_LINKED',
      'this context lineage is already explicitly linked to a portfolio',
      'portfolio',
    );
  }
  for (const key of Object.keys(link)) {
    if (PORTFOLIO_ACCESS_KEY_SET.has(key.toLowerCase())) {
      fail(
        'WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED',
        `portfolio linking cannot carry "${key}": membership/linkage never grants repository, credential, memory, model or dataset access`,
        key,
        { field: key },
      );
    }
    if (key !== 'portfolio' && IMMUTABLE_LINEAGE_FIELDS.includes(key)) {
      fail('WORK_CONTEXT_SCOPE_IMMUTABLE', `${key} cannot change through portfolio linking`, key, { field: key });
    }
    if (
      key !== 'operationId' &&
      key !== 'portfolio' &&
      key !== 'linkedByPrincipalId' &&
      !WORK_CONTEXT_PROPAGATION_FIELDS.includes(key)
    ) {
      fail('WORK_CONTEXT_UNKNOWN_FIELD', `unknown portfolio link field "${key}"`, key, { field: key });
    }
  }
  if (link.portfolio === undefined || link.portfolio === null) {
    fail('WORK_CONTEXT_REQUIRED_FIELD', 'portfolio is required for an explicit portfolio link', 'portfolio');
  }
  const portfolio = normalizeWorkRef(link.portfolio, 'portfolio', 'portfolio');
  if (link.operationId === undefined || link.operationId === null) {
    fail('WORK_CONTEXT_REQUIRED_FIELD', 'operationId is required for portfolio linking', 'operationId');
  }
  const operationId = requireText(link.operationId, 'operationId');
  if (parent.lineage.some((entry) => entry.operationId === operationId)) {
    fail(
      'WORK_CONTEXT_OPERATION_REPLAYED',
      `operationId "${operationId}" already exists in this context lineage; operation IDs are immutable`,
      'operationId',
    );
  }
  const linkedByPrincipalId = requireText(link.linkedByPrincipalId, 'linkedByPrincipalId');
  const overrides = {};
  for (const field of WORK_CONTEXT_PROPAGATION_FIELDS) {
    if (hasOwn(link, field)) overrides[field] = link[field];
  }
  let version;
  if (hasOwn(link, 'version')) {
    if (!Number.isInteger(link.version) || link.version <= parent.version) {
      fail(
        'WORK_CONTEXT_VERSION_NOT_ADVANCED',
        'portfolio linking must advance context.version beyond the parent version',
        'version',
      );
    }
    version = link.version;
  } else {
    version = parent.version + 1;
  }
  const merged = {
    ...parent,
    ...overrides,
    version,
    portfolio,
    portfolioLink: {
      explicit: true,
      linkedByPrincipalId,
      linkedByOperationId: operationId,
    },
    operationId,
    lineage: [...parent.lineage, { operationId, parentOperationId: parent.operationId }],
  };
  assertScopeUnchanged(parent, merged);
  return validateWorkContext(merged);
}

/**
 * True when two contexts share tenant and workspace scope; otherwise throws.
 * @param {WorkContext} left
 * @param {WorkContext} right
 * @returns {true}
 */
export function assertSameWorkScope(left, right) {
  const a = validateWorkContext(left);
  const b = validateWorkContext(right);
  if (a.tenantId !== b.tenantId) {
    fail(
      'WORK_CONTEXT_TENANT_MISMATCH',
      'cross-tenant context comparison is blocked',
      'tenantId',
      { expected: a.tenantId, actual: b.tenantId },
    );
  }
  if (!sameWorkRef(a.workspace, b.workspace)) {
    fail(
      'WORK_CONTEXT_WORKSPACE_MISMATCH',
      'contexts belong to different workspaces',
      'workspace',
    );
  }
  return true;
}

/**
 * Assert that a candidate context preserves operation immutability: reusing an
 * operation ID with a different digest is refused, and a child lineage must
 * keep the previous lineage as an unchanged prefix. Returns true when valid.
 * @param {WorkContext} previous
 * @param {WorkContext} candidate
 * @returns {true}
 */
export function assertOperationImmutability(previous, candidate) {
  const before = validateWorkContext(previous);
  const after = validateWorkContext(candidate);
  const beforeDigest = digestWorkContext(before);
  const afterDigest = digestWorkContext(after);
  if (after.operationId === before.operationId) {
    if (afterDigest !== beforeDigest) {
      fail(
        'WORK_CONTEXT_OPERATION_MUTATED',
        `operationId "${before.operationId}" already has a different context digest`,
        'operationId',
        { operationId: before.operationId },
      );
    }
    return true;
  }
  const preservesPrefix = after.lineage.length >= before.lineage.length &&
    before.lineage.every((entry, index) => (
      after.lineage[index].operationId === entry.operationId &&
      after.lineage[index].parentOperationId === entry.parentOperationId
    ));
  if (!preservesPrefix) {
    fail(
      'WORK_CONTEXT_LINEAGE_REWRITTEN',
      'candidate lineage does not preserve the previous lineage as an unchanged prefix',
      'lineage',
    );
  }
  return true;
}

/**
 * Verify an ordered context ledger (e.g. operation audit records): scope stays
 * constant, operation IDs are immutable (same ID ⇒ same digest), and every
 * later context extends the previous lineage rather than rewriting it.
 * @param {WorkContext[]} contexts
 * @returns {{ ok: true, count: number, operationIds: ReadonlyArray<string>, tipDigest: string }}
 */
export function verifyOperationLedger(contexts) {
  if (!Array.isArray(contexts) || contexts.length === 0) {
    fail('WORK_CONTEXT_LINEAGE_INVALID', 'operation ledger must be a non-empty array', 'ledger');
  }
  const digestsByOperation = new Map();
  let previous = null;
  let tipDigest = null;
  contexts.forEach((candidate, index) => {
    const context = validateWorkContext(candidate);
    const digest = digestWorkContext(context);
    const known = digestsByOperation.get(context.operationId);
    if (known !== undefined && known !== digest) {
      fail(
        'WORK_CONTEXT_OPERATION_MUTATED',
        `ledger operationId "${context.operationId}" has conflicting context digests`,
        `ledger[${index}].operationId`,
        { operationId: context.operationId },
      );
    }
    digestsByOperation.set(context.operationId, digest);
    if (previous !== null) {
      if (previous.tenantId !== context.tenantId) {
        fail(
          'WORK_CONTEXT_TENANT_MISMATCH',
          'a context ledger cannot span tenants',
          `ledger[${index}].tenantId`,
        );
      }
      if (!sameWorkRef(previous.workspace, context.workspace)) {
        fail(
          'WORK_CONTEXT_WORKSPACE_MISMATCH',
          'a context ledger cannot span workspaces',
          `ledger[${index}].workspace`,
        );
      }
      if (
        context.operationId !== previous.operationId &&
        !(context.lineage.length >= previous.lineage.length &&
          previous.lineage.every((entry, i) => (
            context.lineage[i].operationId === entry.operationId &&
            context.lineage[i].parentOperationId === entry.parentOperationId
          )))
      ) {
        fail(
          'WORK_CONTEXT_LINEAGE_REWRITTEN',
          'a later ledger context must extend the previous lineage as an unchanged prefix',
          `ledger[${index}].lineage`,
        );
      }
      assertOperationImmutability(previous, context);
    }
    previous = context;
    tipDigest = digest;
  });
  const last = previous;
  return Object.freeze({
    ok: true,
    count: contexts.length,
    operationIds: Object.freeze(last.lineage.map((entry) => entry.operationId)),
    tipDigest,
  });
}

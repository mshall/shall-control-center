import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as seams from '../src/workContextSeams.js';
import {
  WORK_CONTEXT_SEAMS_SCHEMA,
  WORK_CONTEXT_SCHEMA,
  WORK_CONTEXT_SCHEMA_VERSION,
  LEGACY_WORK_CONTEXT_SCHEMA,
  LEGACY_WORK_CONTEXT_SCHEMA_VERSION,
  SUPPORTED_WORK_CONTEXT_SCHEMA_VERSIONS,
  WORK_CONTEXT_DIGEST_ALGORITHM,
  WORK_REF_KINDS,
  WORK_REF_OPTIONAL_KINDS,
  WORK_REF_PREFIXES,
  WORK_CONTEXT_CLASSIFICATIONS,
  WORK_CONTEXT_VISIBILITY_SCOPES,
  WORK_CONTEXT_AUTHORIZATION_BASES,
  WORK_CONTEXT_OWNERSHIP_TYPES,
  WORK_CONTEXT_PROVENANCE_ORIGINS,
  WORK_CONTEXT_PORTFOLIO_ACCESS_KEYS,
  WORK_CONTEXT_PROPAGATION_FIELDS,
  WorkContextSeamError,
  makeWorkRef,
  formatWorkRef,
  parseWorkRef,
  workRefKey,
  sameWorkRef,
  stableWorkId,
  createWorkContext,
  validateWorkContext,
  canonicalWorkContextJson,
  digestWorkContext,
  migrateWorkContext,
  propagateWorkContext,
  linkPortfolioToContext,
  assertSameWorkScope,
  assertOperationImmutability,
  verifyOperationLedger,
} from '../src/workContextSeams.js';

const TENANT = 'tenant-acme';
const WORKSPACE_ID = 'w_shall_legacy_01';
const WORKSPACE = makeWorkRef('workspace', WORKSPACE_ID);
const PORTFOLIO = makeWorkRef('portfolio', 'pf_acme_multi');
const REQUIRED_TOP_LEVEL = [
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

function baseInput(overrides = {}) {
  return {
    tenantId: TENANT,
    workspace: WORKSPACE,
    ownership: { ownerType: 'principal', ownerId: 'owner-1' },
    visibility: { scope: 'workspace' },
    authorization: {
      principalId: 'actor-1',
      tenantId: TENANT,
      basis: 'session',
      decisionRef: 'session:abc',
    },
    classification: 'internal',
    permittedRegion: 'ae',
    provenance: { origin: 'user', sourceRef: 'workspace:w_shall_legacy_01' },
    version: 1,
    revision: 'rev-1',
    costReservationId: 'res-1',
    runId: 'run-1',
    attempt: 1,
    auditCorrelationId: 'audit-1',
    operationId: 'op-1',
    ...overrides,
  };
}

const baseContext = (overrides) => createWorkContext(baseInput(overrides));

function without(object, key) {
  const copy = { ...object };
  delete copy[key];
  return copy;
}

function assertSeamError(fn, code, path) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof WorkContextSeamError, `expected WorkContextSeamError, got ${error}`);
    assert.equal(error.code, code);
    if (path !== undefined) assert.equal(error.path, path);
    return true;
  });
}

function legacyInput(overrides = {}) {
  return {
    schema: LEGACY_WORK_CONTEXT_SCHEMA,
    schemaVersion: LEGACY_WORK_CONTEXT_SCHEMA_VERSION,
    tenantId: TENANT,
    workspaceId: WORKSPACE_ID,
    ownerId: 'owner-legacy',
    principalId: 'actor-legacy',
    visibility: 'workspace',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Surface and stable identity
// ---------------------------------------------------------------------------

test('seam identity is versioned and exposes no capability/profile or portfolio feature API', () => {
  assert.equal(WORK_CONTEXT_SEAMS_SCHEMA, 'shall.workContextSeams.v1');
  assert.equal(WORK_CONTEXT_SCHEMA, 'shall.workContext.v1');
  assert.equal(WORK_CONTEXT_SCHEMA_VERSION, 1);
  assert.equal(LEGACY_WORK_CONTEXT_SCHEMA, 'shall.workspaceContext.v0');
  assert.equal(LEGACY_WORK_CONTEXT_SCHEMA_VERSION, 0);
  assert.deepEqual([...SUPPORTED_WORK_CONTEXT_SCHEMA_VERSIONS], [0, 1]);
  assert.equal(WORK_CONTEXT_DIGEST_ALGORITHM, 'sha256');
  assert.deepEqual([...WORK_REF_OPTIONAL_KINDS], ['portfolio']);

  const exportNames = Object.keys(seams);
  for (const forbidden of [/capability/i, /profile/i, /createPortfolio/i, /archivePortfolio/i, /grantAccess/i, /authorizeAccess/i]) {
    assert.equal(exportNames.some((name) => forbidden.test(name)), false, `unexpected export matching ${forbidden}`);
  }
});

test('all thirteen reference kinds have deterministic prefixed stable IDs', () => {
  assert.deepEqual([...WORK_REF_KINDS], [
    'portfolio', 'workspace', 'project', 'repository', 'service', 'artifact', 'dataset',
    'model', 'experiment', 'simulation', 'worker', 'deployment', 'evidence',
  ]);
  for (const kind of WORK_REF_KINDS) {
    const prefix = WORK_REF_PREFIXES[kind];
    assert.equal(typeof prefix, 'string');
    const first = stableWorkId(kind, 'natural-key-1');
    const second = stableWorkId(kind, ' natural-key-1 ');
    assert.equal(first, second, 'stable ID ignores surrounding whitespace in the natural key');
    assert.equal(first, stableWorkId(kind, 'natural-key-1'));
    assert.match(first, new RegExp(`^${prefix}_[0-9a-f]{24}$`));
    // The generated ID is a valid opaque ref id.
    assert.equal(makeWorkRef(kind, first).id, first);
    assert.notEqual(first, stableWorkId(kind, 'natural-key-2'));
  }
  // Same natural key in different kinds never collides.
  const ids = new Set(WORK_REF_KINDS.map((kind) => stableWorkId(kind, 'shared-key')));
  assert.equal(ids.size, WORK_REF_KINDS.length);
  assertSeamError(() => stableWorkId('patient', 'x'), 'WORK_CONTEXT_INVALID_WORK_REF_KIND');
  assertSeamError(() => stableWorkId('workspace', '   '), 'WORK_CONTEXT_INVALID_WORK_REF');
});

test('typed refs round-trip through the canonical text form (including legacy workspace ids)', () => {
  for (const kind of WORK_REF_KINDS) {
    const ref = makeWorkRef(kind, `opaque_${kind}_id`);
    assert.deepEqual(ref, { kind, id: `opaque_${kind}_id` });
    assert.equal(Object.isFrozen(ref), true);
    const text = formatWorkRef(ref);
    assert.equal(text, `${kind}:opaque_${kind}_id`);
    assert.deepEqual(parseWorkRef(text), ref);
    assert.equal(formatWorkRef(parseWorkRef(text)), text);
    assert.equal(workRefKey(ref), text);
    assert.equal(sameWorkRef(ref, makeWorkRef(kind, `opaque_${kind}_id`)), true);
    assert.equal(sameWorkRef(ref, makeWorkRef(kind, 'different-id')), false);
  }
  // Existing workspace IDs are opaque and never rewritten to a new prefix.
  const legacyRef = makeWorkRef('workspace', 'w_shall_legacy_01');
  assert.equal(legacyRef.id, WORKSPACE_ID);
  assert.deepEqual(parseWorkRef('workspace:w_shall_legacy_01'), legacyRef);
  // Percent-encoding makes awkward IDs round-trip exactly.
  const oddRef = makeWorkRef('artifact', 'artifact:with/slash and space');
  const oddText = formatWorkRef(oddRef);
  assert.equal(oddText, 'artifact:artifact%3Awith%2Fslash%20and%20space');
  assert.deepEqual(parseWorkRef(oddText), oddRef);
  // Malformed references fail closed.
  assertSeamError(() => parseWorkRef('workspace'), 'WORK_CONTEXT_INVALID_WORK_REF');
  assertSeamError(() => parseWorkRef('unknown:abc'), 'WORK_CONTEXT_INVALID_WORK_REF_KIND');
  assertSeamError(() => parseWorkRef('workspace:%ZZ'), 'WORK_CONTEXT_INVALID_WORK_REF');
  assertSeamError(() => makeWorkRef('workspace', ' padded '), 'WORK_CONTEXT_INVALID_WORK_REF');
  assertSeamError(() => makeWorkRef('workspace', ''), 'WORK_CONTEXT_INVALID_WORK_REF');
  assertSeamError(() => makeWorkRef('workspace', 'bad\u0000id'), 'WORK_CONTEXT_INVALID_WORK_REF');
});

// ---------------------------------------------------------------------------
// Backward compatibility: standalone workspace contexts + v0 migration
// ---------------------------------------------------------------------------

test('existing workspaces default standalone without a portfolio or any portfolio link', () => {
  const context = baseContext();
  assert.equal(context.schema, WORK_CONTEXT_SCHEMA);
  assert.equal(context.schemaVersion, 1);
  assert.equal(context.portfolio, null);
  assert.equal(context.portfolioLink, null);
  assert.equal(context.workspace.kind, 'workspace');
  assert.equal(context.workspace.id, WORKSPACE_ID, 'existing workspace id is preserved verbatim');
  assert.deepEqual(context.lineage, [{ operationId: 'op-1', parentOperationId: null }]);
  assert.deepEqual(validateWorkContext(JSON.parse(JSON.stringify(context))), context);
});

test('v1 contexts that omit optional portfolio/run/cost fields remain valid and digest the same', () => {
  const minimalInput = baseInput();
  for (const optional of ['portfolio', 'portfolioLink', 'costReservationId', 'runId', 'attempt']) {
    delete minimalInput[optional];
  }
  const normalized = createWorkContext(minimalInput);
  assert.equal(normalized.portfolio, null);
  assert.equal(normalized.portfolioLink, null);
  assert.equal(normalized.costReservationId, null);
  assert.equal(normalized.runId, null);
  assert.equal(normalized.attempt, null);
  assert.deepEqual(validateWorkContext(normalized), normalized);
  // A context document that never had the optional fields is valid and
  // digests identically to one that spells out their null defaults.
  const strippedFromCanonical = { ...normalized };
  delete strippedFromCanonical.portfolio;
  delete strippedFromCanonical.portfolioLink;
  delete strippedFromCanonical.costReservationId;
  delete strippedFromCanonical.runId;
  delete strippedFromCanonical.attempt;
  assert.equal(digestWorkContext(strippedFromCanonical), digestWorkContext(normalized));

  const explicitNull = baseContext({
    portfolio: null,
    portfolioLink: null,
    costReservationId: null,
    runId: null,
    attempt: null,
  });
  assert.equal(digestWorkContext(explicitNull), digestWorkContext(normalized));
});

test('a legacy v0 standalone workspace context migrates to canonical v1 with no portfolio', () => {
  const migrated = migrateWorkContext(legacyInput());
  assert.equal(migrated.schema, WORK_CONTEXT_SCHEMA);
  assert.equal(migrated.schemaVersion, 1);
  assert.equal(migrated.tenantId, TENANT);
  assert.deepEqual(migrated.workspace, { kind: 'workspace', id: WORKSPACE_ID });
  assert.equal(migrated.portfolio, null);
  assert.equal(migrated.portfolioLink, null);
  assert.deepEqual(migrated.ownership, { ownerType: 'principal', ownerId: 'owner-legacy' });
  assert.deepEqual(migrated.visibility, { scope: 'workspace' });
  assert.deepEqual(migrated.authorization, {
    principalId: 'actor-legacy',
    tenantId: TENANT,
    basis: 'legacy-claim',
    decisionRef: 'legacy:workspaceContext/v0',
  });
  // Applied defaults are explicit, deterministic and conservative.
  assert.equal(migrated.classification, 'internal');
  assert.equal(migrated.permittedRegion, 'unrestricted');
  assert.deepEqual(migrated.provenance, { origin: 'legacy-import', sourceRef: LEGACY_WORK_CONTEXT_SCHEMA });
  assert.equal(migrated.version, 1);
  assert.equal(migrated.revision, 'legacy-0');
  assert.equal(migrated.costReservationId, null);
  assert.equal(migrated.runId, null);
  assert.equal(migrated.attempt, null);
  assert.match(migrated.operationId, /^legacy-op-[0-9a-f]{24}$/);
  assert.match(migrated.auditCorrelationId, /^legacy-audit-[0-9a-f]{24}$/);
  assert.deepEqual(migrated.lineage, [{ operationId: migrated.operationId, parentOperationId: null }]);
  assert.deepEqual(validateWorkContext(JSON.parse(JSON.stringify(migrated))), migrated);
  // Migration is deterministic and idempotent (v1 passes straight through).
  assert.equal(migrateWorkContext(legacyInput()).operationId, migrated.operationId);
  assert.equal(digestWorkContext(migrateWorkContext(migrated)), digestWorkContext(migrated));
  assert.deepEqual(migrateWorkContext(migrated), migrated);
});

test('legacy migration preserves explicit legacy values and works without schema markers', () => {
  const unversioned = without(without(legacyInput({
    classification: 'confidential',
    permittedRegion: 'EU',
    revision: 'legacy-rev-7',
    costReservationId: 'res-legacy',
    runId: 'run-legacy',
    attempt: 2,
    auditCorrelationId: 'audit-legacy-7',
    operationId: 'op-legacy-7',
    provenance: { origin: 'import', sourceRef: 'legacy-export:7' },
  }), 'schema'), 'schemaVersion');
  const migrated = migrateWorkContext(unversioned);
  assert.equal(migrated.classification, 'confidential');
  assert.equal(migrated.permittedRegion, 'eu');
  assert.equal(migrated.revision, 'legacy-rev-7');
  assert.equal(migrated.costReservationId, 'res-legacy');
  assert.equal(migrated.runId, 'run-legacy');
  assert.equal(migrated.attempt, 2);
  assert.equal(migrated.auditCorrelationId, 'audit-legacy-7');
  assert.equal(migrated.operationId, 'op-legacy-7');
  assert.deepEqual(migrated.provenance, { origin: 'import', sourceRef: 'legacy-export:7' });
  assert.deepEqual(migrated.lineage, [{ operationId: 'op-legacy-7', parentOperationId: null }]);
});

test('legacy migration refuses ownership as authorization and unknown fields/versions', () => {
  assertSeamError(
    () => migrateWorkContext(without(legacyInput(), 'principalId')),
    'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
    'principalId',
  );
  assertSeamError(
    () => migrateWorkContext(legacyInput({ portfolio: PORTFOLIO })),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'portfolio',
  );
  assertSeamError(
    () => migrateWorkContext(legacyInput({ schemaVersion: 2 })),
    'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
  );
  assertSeamError(
    () => migrateWorkContext(legacyInput({ schema: 'shall.workspaceContext.v2' })),
    'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
  );
  assertSeamError(
    () => migrateWorkContext({ schema: 'shall.workContext.v9', schemaVersion: 9 }),
    'WORK_CONTEXT_UNSUPPORTED_SCHEMA',
  );
  assertSeamError(
    () => migrateWorkContext(legacyInput({ visibility: 'public' })),
    'WORK_CONTEXT_INVALID_FIELD',
    'visibility',
  );
});

// ---------------------------------------------------------------------------
// Ownership, visibility and authorization are separate
// ---------------------------------------------------------------------------

test('ownership can never be supplied as or converted into authorization', () => {
  // Passing the ownership object where authorization belongs is refused.
  assertSeamError(
    () => baseContext({ authorization: { ownerType: 'principal', ownerId: 'owner-1' } }),
    'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
    'authorization.ownerType',
  );
  // Ownership-shaped claims inside an authorization object are refused.
  assertSeamError(
    () => baseContext({
      authorization: {
        principalId: 'actor-1', tenantId: TENANT, basis: 'session',
        decisionRef: 'session:abc', isOwner: true,
      },
    }),
    'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
    'authorization.isOwner',
  );
  assertSeamError(
    () => baseContext({
      authorization: {
        principalId: 'actor-1', tenantId: TENANT, basis: 'ownership',
        decisionRef: 'session:abc',
      },
    }),
    'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
    'authorization.basis',
  );
  assertSeamError(
    () => baseContext({
      authorization: {
        principalId: 'actor-1', tenantId: TENANT, basis: 'session',
        decisionRef: 'ownership:owner-1',
      },
    }),
    'WORK_CONTEXT_OWNERSHIP_IS_NOT_AUTHORIZATION',
    'authorization.decisionRef',
  );
  // No authorization field at all is a required-field failure, even when
  // ownership and tenant-wide visibility are present.
  assertSeamError(
    () => createWorkContext(without(baseInput({ visibility: { scope: 'tenant' } }), 'authorization')),
    'WORK_CONTEXT_REQUIRED_FIELD',
    'authorization',
  );
});

test('ownership, visibility and authorization stay independent; only explicit authorization propagates', () => {
  // A principal may own and act, but only because an explicit authorization
  // decision reference exists separately.
  const samePrincipal = baseContext({
    ownership: { ownerType: 'principal', ownerId: 'actor-1' },
    authorization: {
      principalId: 'actor-1', tenantId: TENANT, basis: 'session', decisionRef: 'session:self',
    },
    visibility: { scope: 'tenant' },
  });
  assert.equal(samePrincipal.ownership.ownerId, 'actor-1');
  assert.equal(samePrincipal.authorization.principalId, 'actor-1');
  assert.equal(samePrincipal.visibility.scope, 'tenant');

  // Visibility and ownership cannot be changed through propagation at all.
  assertSeamError(
    () => propagateWorkContext(samePrincipal, {
      operationId: 'op-2', ownership: { ownerType: 'principal', ownerId: 'owner-2' },
    }),
    'WORK_CONTEXT_SCOPE_IMMUTABLE',
    'ownership',
  );
  assertSeamError(
    () => propagateWorkContext(samePrincipal, {
      operationId: 'op-2', visibility: { scope: 'private' },
    }),
    'WORK_CONTEXT_SCOPE_IMMUTABLE',
    'visibility',
  );
  // Changing the acting principal requires an explicit, separate authorization
  // reference — inheriting from ownership is impossible.
  const next = propagateWorkContext(samePrincipal, {
    operationId: 'op-2',
    authorization: {
      principalId: 'actor-2', tenantId: TENANT, basis: 'explicit-grant', decisionRef: 'grant:42',
    },
  });
  assert.equal(next.authorization.principalId, 'actor-2');
  assert.equal(next.ownership.ownerId, 'actor-1', 'authorization change never rewrites ownership');
  assert.equal(next.visibility.scope, 'tenant', 'authorization change never changes visibility');
});

// ---------------------------------------------------------------------------
// Tenant / workspace scope
// ---------------------------------------------------------------------------

test('cross-tenant contexts are blocked at validation, propagation and scope comparison', () => {
  assertSeamError(
    () => baseContext({
      authorization: {
        principalId: 'actor-1', tenantId: 'tenant-other', basis: 'session', decisionRef: 'session:abc',
      },
    }),
    'WORK_CONTEXT_TENANT_MISMATCH',
    'authorization.tenantId',
  );
  const context = baseContext();
  assertSeamError(
    () => validateWorkContext({ ...context, tenantId: 'tenant-other' }),
    'WORK_CONTEXT_TENANT_MISMATCH',
    'authorization.tenantId',
  );
  assertSeamError(
    () => propagateWorkContext(context, { operationId: 'op-2', tenantId: 'tenant-other' }),
    'WORK_CONTEXT_SCOPE_IMMUTABLE',
    'tenantId',
  );
  const otherTenant = createWorkContext(baseInput({
    tenantId: 'tenant-other',
    authorization: {
      principalId: 'actor-x', tenantId: 'tenant-other', basis: 'session', decisionRef: 'session:x',
    },
    operationId: 'op-other-tenant',
  }));
  assertSeamError(() => assertSameWorkScope(context, otherTenant), 'WORK_CONTEXT_TENANT_MISMATCH');
  const otherWorkspace = createWorkContext(baseInput({
    workspace: makeWorkRef('workspace', 'w_shall_other'),
    operationId: 'op-other-workspace',
  }));
  assertSeamError(() => assertSameWorkScope(context, otherWorkspace), 'WORK_CONTEXT_WORKSPACE_MISMATCH');
  assert.equal(assertSameWorkScope(context, baseContext()), true);
  assertSeamError(
    () => propagateWorkContext(context, {
      operationId: 'op-2', workspace: makeWorkRef('workspace', 'w_shall_other'),
    }),
    'WORK_CONTEXT_SCOPE_IMMUTABLE',
    'workspace',
  );
});

// ---------------------------------------------------------------------------
// Required fields, strict shapes and fail-closed unknown fields
// ---------------------------------------------------------------------------

test('every required context field is enforced with its path', () => {
  for (const field of REQUIRED_TOP_LEVEL) {
    const input = without(baseInput(), field);
    assertSeamError(() => createWorkContext(input), 'WORK_CONTEXT_REQUIRED_FIELD', field);
  }
  for (const field of ['portfolio', 'portfolioLink', 'costReservationId', 'runId', 'attempt']) {
    assert.doesNotThrow(() => createWorkContext(without(baseInput(), field)));
  }
  const missingNested = [
    ['ownership.ownerId', () => baseInput({ ownership: { ownerType: 'principal' } })],
    ['ownership.ownerType', () => baseInput({ ownership: { ownerId: 'owner-1' } })],
    ['visibility.scope', () => baseInput({ visibility: {} })],
    ['authorization.principalId', () => baseInput({
      authorization: { tenantId: TENANT, basis: 'session', decisionRef: 'session:abc' },
    })],
    ['authorization.tenantId', () => baseInput({
      authorization: { principalId: 'actor-1', basis: 'session', decisionRef: 'session:abc' },
    })],
    ['authorization.basis', () => baseInput({
      authorization: { principalId: 'actor-1', tenantId: TENANT, decisionRef: 'session:abc' },
    })],
    ['authorization.decisionRef', () => baseInput({
      authorization: { principalId: 'actor-1', tenantId: TENANT, basis: 'session' },
    })],
    ['provenance.origin', () => baseInput({ provenance: { sourceRef: 'source' } })],
    ['provenance.sourceRef', () => baseInput({ provenance: { origin: 'user' } })],
  ];
  for (const [path, make] of missingNested) {
    assertSeamError(() => createWorkContext(make()), 'WORK_CONTEXT_REQUIRED_FIELD', path);
  }
});

test('field values are enumerated/typed and invalid values fail closed', () => {
  assertSeamError(() => baseContext({ classification: 'top_secret' }), 'WORK_CONTEXT_INVALID_FIELD', 'classification');
  assertSeamError(() => baseContext({ permittedRegion: 'bad region' }), 'WORK_CONTEXT_INVALID_FIELD', 'permittedRegion');
  assertSeamError(() => baseContext({ version: 0 }), 'WORK_CONTEXT_INVALID_FIELD', 'version');
  assertSeamError(() => baseContext({ version: 1.5 }), 'WORK_CONTEXT_INVALID_FIELD', 'version');
  assertSeamError(() => baseContext({ revision: ' rev-1 ' }), 'WORK_CONTEXT_INVALID_FIELD', 'revision');
  assertSeamError(() => baseContext({ attempt: 0 }), 'WORK_CONTEXT_INVALID_FIELD', 'attempt');
  assertSeamError(() => baseContext({ attempt: '1' }), 'WORK_CONTEXT_INVALID_FIELD', 'attempt');
  assertSeamError(() => baseContext({ ownership: { ownerType: 'robot', ownerId: 'owner-1' } }), 'WORK_CONTEXT_INVALID_FIELD', 'ownership.ownerType');
  assertSeamError(() => baseContext({ visibility: { scope: 'public' } }), 'WORK_CONTEXT_INVALID_FIELD', 'visibility.scope');
  assertSeamError(() => baseContext({
    provenance: { origin: 'user', sourceRef: 'source', recordedAt: 'yesterday' },
  }), 'WORK_CONTEXT_INVALID_FIELD', 'provenance.recordedAt');
  assert.doesNotThrow(() => baseContext({
    provenance: { origin: 'agent', sourceRef: 'agent:run-1', recordedBy: 'agent-1', recordedAt: '2026-12-23T00:00:00Z' },
  }));
  for (const classification of WORK_CONTEXT_CLASSIFICATIONS) {
    assert.equal(baseContext({ classification }).classification, classification);
  }
  for (const scope of WORK_CONTEXT_VISIBILITY_SCOPES) {
    assert.equal(baseContext({ visibility: { scope } }).visibility.scope, scope);
  }
  for (const basis of WORK_CONTEXT_AUTHORIZATION_BASES) {
    assert.equal(baseContext({
      authorization: { principalId: 'actor-1', tenantId: TENANT, basis, decisionRef: 'decision:1' },
    }).authorization.basis, basis);
  }
  for (const ownerType of WORK_CONTEXT_OWNERSHIP_TYPES) {
    assert.equal(baseContext({ ownership: { ownerType, ownerId: 'owner-1' } }).ownership.ownerType, ownerType);
  }
  for (const origin of WORK_CONTEXT_PROVENANCE_ORIGINS) {
    assert.equal(baseContext({ provenance: { origin, sourceRef: 'source' } }).provenance.origin, origin);
  }
});

test('unknown fields fail closed at the root and in every nested shape', () => {
  assertSeamError(() => baseContext({ extraField: true }), 'WORK_CONTEXT_UNKNOWN_FIELD', 'extraField');
  assertSeamError(
    () => baseContext({ ownership: { ownerType: 'principal', ownerId: 'owner-1', extra: true } }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'ownership.extra',
  );
  assertSeamError(
    () => baseContext({ visibility: { scope: 'workspace', extra: true } }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'visibility.extra',
  );
  assertSeamError(
    () => baseContext({
      authorization: {
        principalId: 'actor-1', tenantId: TENANT, basis: 'session', decisionRef: 'session:abc', extra: true,
      },
    }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'authorization.extra',
  );
  assertSeamError(
    () => baseContext({ provenance: { origin: 'user', sourceRef: 'source', extra: true } }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'provenance.extra',
  );
  assertSeamError(
    () => baseContext({ workspace: { kind: 'workspace', id: WORKSPACE_ID, extra: true } }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'workspace.extra',
  );
  assertSeamError(
    () => baseContext({ lineage: [{ operationId: 'op-1', parentOperationId: null, extra: true }] }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'lineage[0].extra',
  );
  assertSeamError(
    () => propagateWorkContext(baseContext(), { operationId: 'op-2', unexpected: true }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'unexpected',
  );
  assertSeamError(
    () => validateWorkContext({ ...baseContext(), extraField: true }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'extraField',
  );
});

// ---------------------------------------------------------------------------
// Propagation: inheritance, immutability, no mutation
// ---------------------------------------------------------------------------

test('propagation inherits the bundle, applies explicit overrides and never mutates the parent', () => {
  const parent = baseContext();
  const parentSnapshot = JSON.stringify(parent);
  const parentDigest = digestWorkContext(parent);
  assert.equal(Object.isFrozen(parent), true);
  assert.equal(Object.isFrozen(parent.lineage[0]), true);

  const child = propagateWorkContext(parent, {
    operationId: 'op-2',
    classification: 'confidential',
    permittedRegion: 'eu',
    auditCorrelationId: 'audit-2',
    costReservationId: 'res-2',
    runId: 'run-2',
    attempt: 2,
    provenance: { origin: 'agent', sourceRef: 'agent:step-2' },
  });

  // Parent is byte-identical after propagation and its digest is unchanged.
  assert.equal(JSON.stringify(parent), parentSnapshot);
  assert.equal(digestWorkContext(parent), parentDigest);
  assert.equal(parent.lineage.length, 1);

  assert.notEqual(child, parent);
  assert.equal(Object.isFrozen(child), true);
  assert.equal(Object.isFrozen(child.lineage), true);
  assert.equal(Object.isFrozen(child.lineage[1]), true);
  assert.equal(Object.isFrozen(child.authorization), true);
  assert.equal(Object.isFrozen(child.provenance), true);

  // Overridden fields are applied; every other bundle field is inherited.
  assert.equal(child.operationId, 'op-2');
  assert.equal(child.classification, 'confidential');
  assert.equal(child.permittedRegion, 'eu');
  assert.equal(child.auditCorrelationId, 'audit-2');
  assert.equal(child.costReservationId, 'res-2');
  assert.equal(child.runId, 'run-2');
  assert.equal(child.attempt, 2);
  assert.deepEqual(child.provenance, { origin: 'agent', sourceRef: 'agent:step-2' });
  assert.equal(child.tenantId, parent.tenantId);
  assert.deepEqual(child.workspace, parent.workspace);
  assert.deepEqual(child.ownership, parent.ownership);
  assert.deepEqual(child.visibility, parent.visibility);
  assert.deepEqual(child.authorization, parent.authorization);
  assert.equal(child.revision, parent.revision);
  assert.equal(child.version, parent.version + 1, 'version advances automatically when omitted');
  assert.deepEqual(child.lineage, [
    { operationId: 'op-1', parentOperationId: null },
    { operationId: 'op-2', parentOperationId: 'op-1' },
  ]);
  assert.notEqual(digestWorkContext(child), parentDigest);
  assert.deepEqual(validateWorkContext(child), child);

  // A third operation extends the same immutable prefix.
  const grandchild = propagateWorkContext(child, { operationId: 'op-3', version: 7, revision: 'rev-3' });
  assert.deepEqual(grandchild.lineage, [
    { operationId: 'op-1', parentOperationId: null },
    { operationId: 'op-2', parentOperationId: 'op-1' },
    { operationId: 'op-3', parentOperationId: 'op-2' },
  ]);
  assert.equal(grandchild.version, 7);
  assert.equal(grandchild.revision, 'rev-3');
  assert.equal(child.lineage.length, 2, 'child lineage was not mutated by the grandchild');
});

test('propagation refuses replayed operation IDs, scope changes, version regressions and bad fields', () => {
  const parent = baseContext();
  assertSeamError(
    () => propagateWorkContext(parent, { operationId: 'op-1' }),
    'WORK_CONTEXT_OPERATION_REPLAYED',
    'operationId',
  );
  for (const [field, value] of [
    ['tenantId', 'tenant-other'],
    ['workspace', makeWorkRef('workspace', 'w_shall_other')],
    ['ownership', { ownerType: 'principal', ownerId: 'owner-2' }],
    ['visibility', { scope: 'private' }],
    ['portfolio', PORTFOLIO],
    ['portfolioLink', { explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1' }],
    ['lineage', [{ operationId: 'op-1', parentOperationId: null }]],
    ['schema', 'shall.workContext.v99'],
    ['schemaVersion', 99],
  ]) {
    assertSeamError(
      () => propagateWorkContext(parent, { operationId: 'op-2', [field]: value }),
      'WORK_CONTEXT_SCOPE_IMMUTABLE',
      field,
    );
  }
  assertSeamError(
    () => propagateWorkContext(parent, { operationId: 'op-2', version: 1 }),
    'WORK_CONTEXT_VERSION_NOT_ADVANCED',
    'version',
  );
  assertSeamError(
    () => propagateWorkContext(parent, { operationId: 'op-2', version: 0 }),
    'WORK_CONTEXT_VERSION_NOT_ADVANCED',
    'version',
  );
  assertSeamError(
    () => propagateWorkContext(parent, { operationId: 'op-2', unknownField: 1 }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'unknownField',
  );
  assertSeamError(() => propagateWorkContext(parent, {}), 'WORK_CONTEXT_REQUIRED_FIELD', 'operationId');
  assertSeamError(
    () => propagateWorkContext(parent, { operationId: 'op-2', auditCorrelationId: ' padded ' }),
    'WORK_CONTEXT_INVALID_FIELD',
    'auditCorrelationId',
  );
  // Explicit authorization override is the only way to change acting principal,
  // and it is re-validated against the same tenant.
  assertSeamError(
    () => propagateWorkContext(parent, {
      operationId: 'op-2',
      authorization: {
        principalId: 'actor-x', tenantId: 'tenant-other', basis: 'session', decisionRef: 'session:x',
      },
    }),
    'WORK_CONTEXT_TENANT_MISMATCH',
    'authorization.tenantId',
  );
  for (const field of WORK_CONTEXT_PROPAGATION_FIELDS) {
    assert.equal(typeof field, 'string');
  }
});

// ---------------------------------------------------------------------------
// Lineage and immutable operation IDs
// ---------------------------------------------------------------------------

test('lineage must be a contiguous, unique, tip-consistent parent chain', () => {
  assertSeamError(
    () => baseContext({
      operationId: 'op-2',
      lineage: [
        { operationId: 'op-1', parentOperationId: null },
        { operationId: 'op-2', parentOperationId: 'op-x' },
      ],
    }),
    'WORK_CONTEXT_LINEAGE_INVALID',
    'lineage[1].parentOperationId',
  );
  assertSeamError(
    () => baseContext({
      operationId: 'op-2',
      lineage: [
        { operationId: 'op-1', parentOperationId: 'op-0' },
        { operationId: 'op-2', parentOperationId: 'op-1' },
      ],
    }),
    'WORK_CONTEXT_LINEAGE_INVALID',
    'lineage[0].parentOperationId',
  );
  assertSeamError(
    () => baseContext({
      operationId: 'op-2',
      lineage: [
        { operationId: 'op-1', parentOperationId: null },
        { operationId: 'op-1', parentOperationId: 'op-1' },
      ],
    }),
    'WORK_CONTEXT_LINEAGE_INVALID',
    'lineage[1].operationId',
  );
  assertSeamError(
    () => baseContext({
      operationId: 'op-3',
      lineage: [
        { operationId: 'op-1', parentOperationId: null },
        { operationId: 'op-2', parentOperationId: 'op-1' },
      ],
    }),
    'WORK_CONTEXT_LINEAGE_INVALID',
    'operationId',
  );
  assertSeamError(
    () => baseContext({ lineage: [] }),
    'WORK_CONTEXT_LINEAGE_INVALID',
    'lineage',
  );
  assertSeamError(
    () => baseContext({ lineage: 'op-1' }),
    'WORK_CONTEXT_LINEAGE_INVALID',
    'lineage',
  );
});

test('operation IDs are immutable and candidate contexts must extend the prior lineage', () => {
  const parent = baseContext();
  const child = propagateWorkContext(parent, { operationId: 'op-2' });
  const grandchild = propagateWorkContext(child, { operationId: 'op-3' });

  assert.equal(assertOperationImmutability(parent, parent), true);
  assert.equal(assertOperationImmutability(parent, child), true);
  assert.equal(assertOperationImmutability(child, grandchild), true);

  // Reusing an operation ID with a different context (digest) is refused.
  const mutatedSameId = { ...parent, classification: 'confidential' };
  assertSeamError(
    () => assertOperationImmutability(parent, mutatedSameId),
    'WORK_CONTEXT_OPERATION_MUTATED',
    'operationId',
  );
  // A different operation ID with a rewritten/unrelated lineage is refused.
  const unrelated = createWorkContext(baseInput({ operationId: 'op-other' }));
  assertSeamError(
    () => assertOperationImmutability(parent, unrelated),
    'WORK_CONTEXT_LINEAGE_REWRITTEN',
    'lineage',
  );

  const ledger = verifyOperationLedger([parent, child, grandchild]);
  assert.equal(ledger.ok, true);
  assert.equal(ledger.count, 3);
  assert.deepEqual([...ledger.operationIds], ['op-1', 'op-2', 'op-3']);
  assert.equal(ledger.tipDigest, digestWorkContext(grandchild));
  assert.equal(Object.isFrozen(ledger), true);
  assert.equal(Object.isFrozen(ledger.operationIds), true);

  // Repeating an idempotent ledger entry is fine; a conflicting digest is not.
  assert.equal(verifyOperationLedger([parent, parent]).ok, true);
  assertSeamError(
    () => verifyOperationLedger([parent, child, { ...child, classification: 'public' }]),
    'WORK_CONTEXT_OPERATION_MUTATED',
    'ledger[2].operationId',
  );
  // A later ledger entry may not reset the lineage or cross tenant/workspace.
  assertSeamError(
    () => verifyOperationLedger([parent, unrelated]),
    'WORK_CONTEXT_LINEAGE_REWRITTEN',
    'ledger[1].lineage',
  );
  const otherTenant = createWorkContext(baseInput({
    tenantId: 'tenant-other',
    authorization: {
      principalId: 'actor-x', tenantId: 'tenant-other', basis: 'session', decisionRef: 'session:x',
    },
    operationId: 'op-tenant-other',
  }));
  assertSeamError(
    () => verifyOperationLedger([parent, otherTenant]),
    'WORK_CONTEXT_TENANT_MISMATCH',
    'ledger[1].tenantId',
  );
  assertSeamError(() => verifyOperationLedger([]), 'WORK_CONTEXT_LINEAGE_INVALID', 'ledger');
  assertSeamError(() => verifyOperationLedger('nope'), 'WORK_CONTEXT_LINEAGE_INVALID', 'ledger');
});

// ---------------------------------------------------------------------------
// Digest
// ---------------------------------------------------------------------------

test('context digest is deterministic SHA-256 over canonical JSON and is key-order independent', () => {
  const context = baseContext();
  const digest = digestWorkContext(context);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, digestWorkContext(context));
  assert.equal(digest, createHash('sha256').update(canonicalWorkContextJson(context), 'utf8').digest('hex'));
  assert.equal(canonicalWorkContextJson(context), canonicalWorkContextJson(JSON.parse(JSON.stringify(context))));

  // Reversing top-level and nested key insertion order yields the same digest.
  const reorderedInput = Object.fromEntries(Object.entries(baseInput()).reverse());
  reorderedInput.provenance = { sourceRef: 'workspace:w_shall_legacy_01', origin: 'user' };
  reorderedInput.ownership = { ownerId: 'owner-1', ownerType: 'principal' };
  assert.equal(digestWorkContext(createWorkContext(reorderedInput)), digest);
  // Region canonicalization is deterministic ('AE' => 'ae').
  assert.equal(digestWorkContext(baseContext({ permittedRegion: 'AE' })), digest);

  // Any material field change changes the digest.
  const variants = [
    baseContext({ classification: 'confidential' }),
    baseContext({ permittedRegion: 'eu' }),
    baseContext({ auditCorrelationId: 'audit-2' }),
    baseContext({ version: 2 }),
    baseContext({ revision: 'rev-2' }),
    baseContext({ operationId: 'op-other' }),
    baseContext({ runId: 'run-other' }),
    baseContext({ attempt: 2 }),
    baseContext({ costReservationId: 'res-other' }),
    baseContext({
      authorization: {
        principalId: 'actor-2', tenantId: TENANT, basis: 'session', decisionRef: 'session:abc',
      },
    }),
    propagateWorkContext(context, { operationId: 'op-2' }),
  ];
  for (const variant of variants) assert.notEqual(digestWorkContext(variant), digest);
  assert.notEqual(
    digestWorkContext(propagateWorkContext(context, { operationId: 'op-2' })),
    digestWorkContext(propagateWorkContext(context, { operationId: 'op-3' })),
  );
});

// ---------------------------------------------------------------------------
// Optional portfolio linking
// ---------------------------------------------------------------------------

test('a portfolio is an opt-in explicit link; standalone remains the default', () => {
  const standalone = baseContext();
  assert.equal(standalone.portfolio, null);
  assert.equal(standalone.portfolioLink, null);

  const linkedInput = baseInput({
    portfolio: PORTFOLIO,
    portfolioLink: { explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1' },
  });
  const linked = createWorkContext(linkedInput);
  assert.deepEqual(linked.portfolio, PORTFOLIO);
  assert.deepEqual(linked.portfolioLink, {
    explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1',
  });
  assert.notEqual(digestWorkContext(linked), digestWorkContext(standalone));
  assert.deepEqual(validateWorkContext(linked), linked);

  // A portfolio ref without an explicit link is refused, as is a link without
  // a portfolio or with explicit:false.
  assertSeamError(
    () => baseContext({ portfolio: PORTFOLIO }),
    'WORK_CONTEXT_PORTFOLIO_LINK_REQUIRED',
    'portfolioLink',
  );
  assertSeamError(
    () => baseContext({
      portfolioLink: { explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1' },
    }),
    'WORK_CONTEXT_PORTFOLIO_LINK_WITHOUT_PORTFOLIO',
    'portfolioLink',
  );
  assertSeamError(
    () => baseContext({
      portfolio: PORTFOLIO,
      portfolioLink: { explicit: false, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1' },
    }),
    'WORK_CONTEXT_PORTFOLIO_LINK_NOT_EXPLICIT',
    'portfolioLink.explicit',
  );
  assertSeamError(
    () => baseContext({
      portfolio: PORTFOLIO,
      portfolioLink: { explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-unknown' },
    }),
    'WORK_CONTEXT_PORTFOLIO_LINK_INVALID',
    'portfolioLink.linkedByOperationId',
  );
  assertSeamError(
    () => baseContext({
      portfolio: WORKSPACE,
      portfolioLink: { explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1' },
    }),
    'WORK_CONTEXT_INVALID_WORK_REF',
    'portfolio.kind',
  );
});

test('linkPortfolioToContext links explicitly in a child operation without mutating the standalone parent', () => {
  const parent = baseContext();
  const parentSnapshot = JSON.stringify(parent);
  const child = linkPortfolioToContext(parent, {
    operationId: 'op-2',
    portfolio: PORTFOLIO,
    linkedByPrincipalId: 'actor-1',
    classification: 'confidential',
  });
  assert.equal(JSON.stringify(parent), parentSnapshot);
  assert.equal(parent.portfolio, null);
  assert.equal(child.portfolio.kind, 'portfolio');
  assert.deepEqual(child.portfolio, PORTFOLIO);
  assert.deepEqual(child.portfolioLink, {
    explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-2',
  });
  assert.equal(child.operationId, 'op-2');
  assert.equal(child.version, parent.version + 1);
  assert.equal(child.classification, 'confidential');
  assert.equal(child.revision, parent.revision);
  assert.equal(child.tenantId, parent.tenantId);
  assert.deepEqual(child.workspace, parent.workspace);
  assert.deepEqual(child.ownership, parent.ownership);
  assert.deepEqual(child.visibility, parent.visibility);
  assert.deepEqual(child.authorization, parent.authorization);
  assert.equal(child.lineage.length, 2);
  assert.equal(child.lineage[1].parentOperationId, 'op-1');
  assert.equal(Object.isFrozen(child), true);
  assert.equal(Object.isFrozen(child.portfolioLink), true);
  assert.deepEqual(validateWorkContext(child), child);
  assert.equal(assertOperationImmutability(parent, child), true);
  // A lineage can be linked only once; relinking needs a fresh context root.
  assertSeamError(
    () => linkPortfolioToContext(child, {
      operationId: 'op-3', portfolio: PORTFOLIO, linkedByPrincipalId: 'actor-1',
    }),
    'WORK_CONTEXT_PORTFOLIO_ALREADY_LINKED',
    'portfolio',
  );
  assertSeamError(
    () => linkPortfolioToContext(parent, {
      operationId: 'op-1', portfolio: PORTFOLIO, linkedByPrincipalId: 'actor-1',
    }),
    'WORK_CONTEXT_OPERATION_REPLAYED',
    'operationId',
  );
  assertSeamError(
    () => linkPortfolioToContext(parent, {
      operationId: 'op-2', portfolio: PORTFOLIO, linkedByPrincipalId: 'actor-1', version: 1,
    }),
    'WORK_CONTEXT_VERSION_NOT_ADVANCED',
    'version',
  );
});

test('portfolio links/membership never imply repository, credential, memory or other access', () => {
  for (const key of WORK_CONTEXT_PORTFOLIO_ACCESS_KEYS) {
    assertSeamError(
      () => linkPortfolioToContext(baseContext(), {
        operationId: 'op-2',
        portfolio: PORTFOLIO,
        linkedByPrincipalId: 'actor-1',
        [key]: true,
      }),
      'WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED',
      key,
    );
  }
  for (const key of ['grants', 'permissions', 'repositories', 'credentials', 'memory', 'roles', 'scopes']) {
    assertSeamError(
      () => baseContext({
        portfolio: PORTFOLIO,
        portfolioLink: {
          explicit: true, linkedByPrincipalId: 'actor-1', linkedByOperationId: 'op-1', [key]: ['x'],
        },
      }),
      'WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED',
      `portfolioLink.${key}`,
    );
  }
  assertSeamError(
    () => baseContext({ portfolioMembership: { portfolioId: 'pf_1', grants: ['repo:read'] } }),
    'WORK_CONTEXT_PORTFOLIO_ACCESS_REFUSED',
    'portfolioMembership',
  );
  // Non-access extras still fail closed as unknown fields on the link.
  assertSeamError(
    () => linkPortfolioToContext(baseContext(), {
      operationId: 'op-2', portfolio: PORTFOLIO, linkedByPrincipalId: 'actor-1', note: 'x',
    }),
    'WORK_CONTEXT_UNKNOWN_FIELD',
    'note',
  );
  // Linking is not a route to changing tenant/workspace/ownership/visibility.
  for (const field of ['tenantId', 'workspace', 'ownership', 'visibility', 'lineage']) {
    const value = field === 'tenantId' ? 'tenant-other' : field === 'workspace'
      ? makeWorkRef('workspace', 'w_shall_other')
      : field === 'ownership' ? { ownerType: 'principal', ownerId: 'owner-2' }
        : field === 'visibility' ? { scope: 'private' } : [{ operationId: 'op-1', parentOperationId: null }];
    assertSeamError(
      () => linkPortfolioToContext(baseContext(), {
        operationId: 'op-2', portfolio: PORTFOLIO, linkedByPrincipalId: 'actor-1', [field]: value,
      }),
      'WORK_CONTEXT_SCOPE_IMMUTABLE',
      field,
    );
  }
});

// ---------------------------------------------------------------------------
// Purity: frozen outputs and untouched inputs
// ---------------------------------------------------------------------------

test('inputs are never mutated and every returned structure is deeply frozen', () => {
  const input = baseInput();
  const snapshot = JSON.stringify(input);
  const context = createWorkContext(input);
  assert.equal(JSON.stringify(input), snapshot, 'createWorkContext must not mutate input');
  assert.equal(Object.isFrozen(context), true);
  assert.equal(Object.isFrozen(context.workspace), true);
  assert.equal(Object.isFrozen(context.ownership), true);
  assert.equal(Object.isFrozen(context.visibility), true);
  assert.equal(Object.isFrozen(context.authorization), true);
  assert.equal(Object.isFrozen(context.provenance), true);
  assert.equal(Object.isFrozen(context.lineage), true);
  assert.throws(() => { context.classification = 'public'; }, TypeError);
  assert.throws(() => { context.ownership.ownerId = 'other'; }, TypeError);
  assert.throws(() => { context.lineage.push({ operationId: 'op-x', parentOperationId: 'op-1' }); }, TypeError);

  const validationInput = JSON.parse(JSON.stringify(context));
  const validationSnapshot = JSON.stringify(validationInput);
  validateWorkContext(validationInput);
  assert.equal(JSON.stringify(validationInput), validationSnapshot, 'validateWorkContext must not mutate input');
  assert.equal(digestWorkContext(validationInput), digestWorkContext(context));
});

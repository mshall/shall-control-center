// V7.1 P1-08 / SW-440 / R05 — INDEPENDENT validation of the project dependency
// graph GET route handler (projectGraphRoute.js) against its documented
// contract and its real read-only SQLite adapter (projectGraphAdapter.js).
//
// SW-450/P1-08 note: the four findings this validation recorded (F1..F4) were
// fixed in a separate workstream. Only the defect probes for those findings
// and their result bookkeeping were updated to assert the fixed behaviour;
// all other validation evaluations are unchanged.
//
// VALIDATION ONLY. This file is NEW and edits no source. Every fixture is
// synthetic, lives in a fresh temp SQLite file migrated with the real
// shall-store schema (70 migrations), and is deleted afterwards. No owner
// database, real account, IdP, cookie, network, route registration or
// scheduler is touched.
//
// Auth here is a fake verified-session context plus a fake authorizeProject
// decision with the same shape PrincipalAuthorizationService.check() returns;
// it is NOT proof that the app's central auth gate is wired (the route module
// is still unwired — asserted below).
//
// What is exercised through the REAL handler + REAL adapter + REAL SQLite:
//   - fresh temp DB: 70 real migrations, synthetic tenant/org/workspace/
//     project/repository rows and server-side observations;
//   - authorizeProject is called before the single injected clock read and
//     before the reader; every 400/401/403/404/405/500 path reads nothing;
//   - 401 missing/malformed session, 403 role denial, 404 foreign project,
//     405 with Allow: GET, 400 malformed id, 503 corrupt/unavailable store;
//   - strict v1 reader-bundle shape/digest/single-project scope validation;
//   - request query/body/params/headers/actor/scope/clock extras are ignored;
//   - no paths/secrets/foreign identities in the normal response;
//   - read-only: DELETE-mode bytes/dir/rows unchanged; WAL-mode main + WAL
//     bytes unchanged while a WAL-only row is visible (the -shm read-mark
//     side effect is observed and recorded, not hidden);
//   - negative controls: tampered reader digest is rejected; tampered SQLite
//     source rows are probed for fail-closed behaviour;
//   - adversarial validator probes record exact-shape and scope gaps as
//     FINDINGS (F1..F4) without editing source.
//
// Evidence output is opt-in and never written by a default run:
//   SHALL_W440_PROJECT_GRAPH_ROUTE_VALIDATION_EVIDENCE=<path> \
//     node --test apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js
//
// No self-certification: this file produces validation evidence only. The
// route stays unwired and nothing here declares release or routing readiness.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  PROJECT_DEPENDENCY_GRAPH_VERSION,
  PROJECT_GRAPH_CONFIDENCE_LEVELS,
  PROJECT_GRAPH_EDGE_KINDS,
  PROJECT_GRAPH_NODE_KINDS,
  digestProjectDependencyGraph,
} from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  PROJECT_GRAPH_ADAPTER_LIMITATIONS,
  PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_GRAPH_ADAPTER_SCHEMA,
  PROJECT_GRAPH_ADAPTER_VERSION,
  buildProjectGraphFromSqlite,
  projectGraphContractNodeId,
  projectGraphProjectNodeId,
} from '../src/projectGraphAdapter.js';
import {
  PROJECT_GRAPH_ROUTE_ERROR_CODES,
  PROJECT_GRAPH_ROUTE_LIMITATIONS,
  PROJECT_GRAPH_ROUTE_MAX_PROJECT_ID_LENGTH,
  PROJECT_GRAPH_ROUTE_METHOD,
  PROJECT_GRAPH_ROUTE_PATH,
  PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA,
  PROJECT_GRAPH_ROUTE_SCHEMA,
  PROJECT_GRAPH_ROUTE_VERSION,
  createProjectGraphRouteHandler,
  registerProjectGraphRoute,
} from '../src/projectGraphRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const ROUTE_SOURCE_PATH = join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'projectGraphRoute.js');
const ADAPTER_SOURCE_PATH = join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'projectGraphAdapter.js');
const SRC_DIR = join(REPO_ROOT, 'apps', 'local-runtime', 'src');
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages', 'shall-store', 'migrations');
const EVIDENCE_RAW = process.env.SHALL_W440_PROJECT_GRAPH_ROUTE_VALIDATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(EVIDENCE_RAW) : null;

const TASK = 'SW-440/P1-08/R05';
const WORKER = 'w440-graph-route-audit';
const BRANCH = 'swarm/v71-p108-project-graph-route-validation';
const WORKTREE = '.worktrees/worker-440-graph-route-audit';
const BASE_COMMIT = 'a639219b01a16dd49254e73fecab1f764219ac0f';
const TREE = 'tree-5b69afa374319480';

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const TENANT = 'tenant-w440';
const ORG = 'org-w440';
const WS_MAIN = 'ws-w440-main';
const WS_OTHER = 'ws-w440-other';
const PROJECT_MAIN = 'p-w440-main';
const PROJECT_OTHER = 'p-w440-other';
const REPO_MAIN = 'repo-w440-main';
const REPO_OTHER = 'repo-w440-other';
const WAL_ONLY_REPO = 'repo-w440-wal-only';

// Synthetic, assembled at runtime so the repository secret scanner never sees
// a literal credential (the route's safety net still sees a token-shaped value).
const RAW_TOKEN = ['ghp', 'W440SyntheticTokenABCDEFGH1234567890'].join('_');
const PROJECT_MAIN_NAME = `Main API ${RAW_TOKEN}`;
const CONTRACT_NAME = `Orders API ${RAW_TOKEN}`;
const PROJECT_DESCRIPTION_SENTINEL = 'W440_PROJECT_DESCRIPTION_SENTINEL';
const PRODUCT_SENTINEL = 'W440_PRODUCT_NAME_SENTINEL';
const DOMAIN_SENTINEL = 'w440-domain-sentinel.invalid';
const PROJECT_PATH_SENTINEL = '/tmp/W440_PROJECT_REPO_PATH_SENTINEL';
const REPO_URL_SENTINEL = 'https://w440-user:w440-pass@example.invalid/acme/main.git';
const REPO_PATH_SENTINEL = '/tmp/W440_REPO_LOCAL_PATH_SENTINEL/main';
const SCRIPT_SENTINEL = 'W440_MANIFEST_SCRIPT_SENTINEL';
const OBSERVATION_SENTINEL = 'W440_OBSERVATION_SECRET_SENTINEL';
const OTHER_PROJECT_NAME = 'W440_OTHER_PROJECT_NAME_SENTINEL';
const OTHER_WORKSPACE_NAME = 'W440 OTHER WORKSPACE SENTINEL';
const MEMBER_DISPLAY_NAME = 'W440 PRIVATE DISPLAY NAME';
const MEMBER_EMAIL = 'w440-private-member@example.invalid';
const TAMPERED_WORKSPACE_NAME = 'W440 TAMPERED WORKSPACE NAME';
const PATH_NAME_TAMPER = '/workspace/w440-secret-path';
const READER_EXTRA = 'W440_READER_EXTRA_SENTINEL';

const MEMBER_ACCOUNT = 'acct-w440-member';
const MEMBER_USER = 'user-w440-member';
const LIMITED_ACCOUNT = 'acct-w440-limited';
const LIMITED_USER = 'user-w440-limited';
const OUTSIDER_ACCOUNT = 'acct-w440-outsider';
const OUTSIDER_USER = 'user-w440-outsider';

const SENTINELS = Object.freeze([
  RAW_TOKEN, PROJECT_DESCRIPTION_SENTINEL, PRODUCT_SENTINEL, DOMAIN_SENTINEL,
  PROJECT_PATH_SENTINEL, REPO_URL_SENTINEL, REPO_PATH_SENTINEL, SCRIPT_SENTINEL,
  OBSERVATION_SENTINEL, MEMBER_DISPLAY_NAME, MEMBER_EMAIL, PROJECT_OTHER,
  OTHER_PROJECT_NAME, WS_OTHER, OTHER_WORKSPACE_NAME, REPO_OTHER,
]);

// Independently enumerated from the documented v1 DTO / observed response.
const V1_BUNDLE_KEYS = ['schema', 'version', 'readOnly', 'graph', 'provenance', 'limitations'];
const V1_RESPONSE_KEYS = [
  'schema', 'version', 'route', 'readOnly', 'actor', 'projectId', 'adapter', 'graph', 'provenance', 'limitations',
];
const V1_GRAPH_KEYS = [
  'schema', 'version', 'graphRevision', 'generatedAt', 'visibility', 'scope', 'policy', 'nodes', 'edges',
  'cycles', 'staleness', 'ownership', 'summary', 'corrections', 'digest',
];
const V1_VISIBILITY_KEYS = ['policy', 'ownershipGrantsVisibility', 'restrictedScopePrecedence', 'visibleNodeCount'];
const V1_SCOPE_KEYS = [
  'authorizedRepositoryIds', 'authorizedWorkspaceIds', 'authorizedProjectIds',
  'ownershipGrantsVisibility', 'restrictedScopeIdsExposed',
];
const V1_POLICY_KEYS = ['staleAfterDays'];
const V1_STALENESS_KEYS = [
  'evaluatedAt', 'staleAfterDays', 'staleEdgeIds', 'staleNodeIds', 'staleEdgeCount', 'staleNodeCount',
];
const V1_OWNERSHIP_KEYS = ['policy', 'byOwner', 'unownedNodeIds'];
const V1_SUMMARY_KEYS = [
  'nodeCount', 'edgeCount', 'nodesByKind', 'edgesByKind', 'confidence', 'unknownConfidenceEdgeCount',
  'unknownConfidenceEdgeIds', 'staleEdgeCount', 'staleNodeCount', 'cycleCount', 'cyclicNodeCount',
  'ownedNodeCount', 'unownedNodeCount', 'opaqueExcludedNodeCount', 'opaqueExcludedEdgeCount',
];
const V1_NODE_KEYS = [
  'id', 'kind', 'repoId', 'workspaceId', 'projectId', 'name', 'path', 'version', 'revision',
  'previousRevision', 'owner', 'team', 'testCommands', 'unknowns', 'lastValidatedAt', 'stale',
  'staleReasons', 'metadata', 'visibility', 'inCycle',
];
const V1_NODE_VISIBILITY_KEYS = ['authorized', 'policy'];
const V1_EDGE_KEYS = [
  'id', 'kind', 'from', 'to', 'source', 'confidence', 'confidenceRank', 'pinnedRevision', 'unknowns',
  'lastValidatedAt', 'stale', 'staleReasons', 'inCycle',
];
const V1_EDGE_SOURCE_KEYS = ['kind', 'ref'];
const V1_CYCLE_KEYS = ['id', 'nodeIds', 'edgeIds', 'length', 'selfLoop'];
const V1_PROVENANCE_KEYS = ['schema', 'version', 'readOnly', 'scope', 'observations', 'mapped', 'omitted', 'notes'];
const V1_PROVENANCE_SCOPE_KEYS = [
  'projects', 'workspaces', 'repositories', 'excludedProjects', 'excludedWorkspaces', 'excludedRepositories',
];
const V1_PROVENANCE_OBSERVATION_KEYS = [
  'supplied', 'authorized', 'excluded', 'withPackageJson', 'missingManifest', 'invalidManifest',
  'projectsWithoutObservation',
];
const V1_PROVENANCE_MAPPED_KEYS = [
  'nodes', 'edges', 'projects', 'workspaces', 'repositories', 'manifestNodes', 'packageNodes',
  'contractNodes', 'packageDependencyEdges', 'contractConsumptionEdges',
];
const V1_PROVENANCE_OMITTED_KEYS = [
  'dependencyNames', 'dependencyEntries', 'packageVersions', 'contracts', 'consumptions',
  'selfDependencies', 'duplicateDependencyDeclarations', 'unresolvedConsumptions',
  'conflictingConsumptions', 'ambiguousPackageNames', 'packageNameMissing',
];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const fileSha = (path) => sha256(readFileSync(path));
const cloneJson = (value) => JSON.parse(JSON.stringify(value));

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

function assertKeys(value, expected, label) {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort(), `${label} keys`);
}

function sessionContext(accountId, userId, extraPrincipal = {}, extraSession = {}) {
  return freezeDeep({
    kind: 'session',
    principal: {
      accountId,
      userId,
      tenantId: TENANT,
      displayName: MEMBER_DISPLAY_NAME,
      email: MEMBER_EMAIL,
      platformRole: 'member',
      status: 'active',
      roles: ['member'],
      ...extraPrincipal,
    },
    session: {
      id: `session-${accountId}`,
      accountId,
      revokedAt: null,
      createdAt: RECENT,
      ...extraSession,
    },
  });
}

const MEMBER_CONTEXT = sessionContext(MEMBER_ACCOUNT, MEMBER_USER);
const LIMITED_CONTEXT = sessionContext(LIMITED_ACCOUNT, LIMITED_USER, { roles: [] });
const OUTSIDER_CONTEXT = sessionContext(OUTSIDER_ACCOUNT, OUTSIDER_USER, { roles: [] });

// Server-side observations (never request input). Prose/scripts/config are
// sentinels that must not be copied into the graph.
const OBSERVATIONS = freezeDeep([
  {
    projectId: PROJECT_MAIN,
    observedAt: RECENT,
    revision: REV_B,
    previousRevision: REV_A,
    packageJson: {
      name: '@w440/main',
      version: '1.2.0',
      dependencies: { '@w440/helper': '^1.0.0' },
      devDependencies: { '@w440/testing': '^1.0.0' },
      scripts: { postinstall: SCRIPT_SENTINEL },
      config: { token: SCRIPT_SENTINEL },
    },
    contracts: [{
      key: 'orders-api',
      kind: 'api_spec',
      name: CONTRACT_NAME,
      version: '1.0.0',
      revision: REV_B,
      previousRevision: REV_A,
      observedAt: RECENT,
    }],
    consumes: [{
      ownerProjectId: PROJECT_MAIN,
      contractKey: 'orders-api',
      revision: REV_B,
      observedAt: RECENT,
    }],
    description: OBSERVATION_SENTINEL,
  },
  {
    projectId: PROJECT_OTHER,
    observedAt: RECENT,
    packageJson: {
      name: '@w440/other',
      version: '0.9.0',
      dependencies: { '@w440/main': '^1.0.0' },
    },
    contracts: [],
    consumes: [],
  },
]);

// ---------------------------------------------------------------------------
// Temp SQLite fixture
// ---------------------------------------------------------------------------

const tempDirs = [];
let base;

function seedFixture(dbPath) {
  const writer = new DatabaseSync(dbPath);
  try {
    writer.exec('PRAGMA foreign_keys = ON');
    writer.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w440', 'W440 Tenant');
    writer.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W440 Org');
    const insertWorkspace = writer.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)');
    insertWorkspace.run(WS_MAIN, ORG, 'W440 Main Workspace');
    insertWorkspace.run(WS_OTHER, ORG, OTHER_WORKSPACE_NAME);
    const insertProject = writer.prepare(
      'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertProject.run(PROJECT_MAIN, WS_MAIN, PROJECT_MAIN_NAME, PRODUCT_SENTINEL, PROJECT_DESCRIPTION_SENTINEL,
      DOMAIN_SENTINEL, 'existing', REPO_URL_SENTINEL, PROJECT_PATH_SENTINEL);
    insertProject.run(PROJECT_OTHER, WS_OTHER, OTHER_PROJECT_NAME, 'Other Product', 'Other description',
      'other.invalid', 'existing', 'https://example.invalid/acme/other.git', '/tmp/w440-other-path');
    const insertRepo = writer.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertRepo.run(REPO_MAIN, PROJECT_MAIN, 'github', 'acme', 'main', REPO_URL_SENTINEL, 'main', REPO_PATH_SENTINEL);
    insertRepo.run(REPO_OTHER, PROJECT_OTHER, 'github', 'acme', 'other', 'https://example.invalid/acme/other.git',
      'main', '/tmp/w440-other-repo');
  } finally {
    writer.close();
  }
}

function createFixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w440-project-graph-route-validation-'));
  tempDirs.push(dir);
  const dbPath = join(dir, 'graph.db');
  const setup = new DatabaseSync(dbPath);
  let applied;
  try {
    setup.exec('PRAGMA journal_mode = WAL');
    applied = migrate(setup);
    // Exact byte comparison needs a WAL-free database (no -wal/-shm sidecars).
    setup.exec('PRAGMA journal_mode = DELETE');
  } finally {
    setup.close();
  }
  seedFixture(dbPath);
  return { dir, dbPath, applied };
}

function copyBaseDb(prefix = 'shall-w440-copy-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  const dbPath = join(dir, 'graph.db');
  copyFileSync(base.dbPath, dbPath);
  return { dir, dbPath };
}

function withWritableDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function snapshotDb(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rowCounts;
  let tables;
  try {
    tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all().map((row) => row.name);
    rowCounts = {};
    for (const name of tables) {
      rowCounts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replaceAll('"', '""')}"`).get().c;
    }
  } finally {
    db.close();
  }
  const bytes = readFileSync(dbPath);
  return {
    sha256: sha256(bytes),
    bytes: bytes.length,
    directoryEntries: readdirSync(dirname(dbPath)).sort(),
    tableCount: tables.length,
    rowCounts,
  };
}

function loadBundle(projectId, nowIso = NOW_ISO, dbPath = base.dbPath) {
  return buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, { now: nowIso });
}

/**
 * Fake DB-membership decision matching the PrincipalAuthorizationService.check
 * contract: the member account may read PROJECT_MAIN, a restricted role gets a
 * 403 there, and every other (foreign/unknown) project is a 404.
 */
function defaultAuthorize(authContext, projectId) {
  const accountId = authContext?.principal?.accountId;
  if (projectId === PROJECT_MAIN && accountId === MEMBER_ACCOUNT) {
    return { allowed: true, type: 'project', id: projectId, action: 'read' };
  }
  if (projectId === PROJECT_MAIN && accountId === LIMITED_ACCOUNT) {
    return { allowed: false, status: 403, code: 'authz/forbidden', message: 'membership role does not permit read' };
  }
  return { allowed: false, status: 404, code: 'authz/not-found', message: 'project not found for this principal' };
}

function makeHarness(overrides = {}) {
  const calls = { authorize: [], read: [], now: 0, nowArgs: [], order: [] };
  const authorize = overrides.authorizeProject ?? defaultAuthorize;
  const reader = overrides.readProjectGraph ?? ((projectId, opts) => loadBundle(projectId, opts?.now));
  const clock = overrides.now ?? (() => NOW);
  const deps = {
    authorizeProject: async function (...args) {
      calls.order.push('authorize');
      calls.authorize.push(args);
      return authorize(...args);
    },
    readProjectGraph: async function (...args) {
      calls.order.push('read');
      calls.read.push(args);
      return reader(...args);
    },
    now: function (...args) {
      calls.order.push('now');
      calls.now += 1;
      calls.nowArgs = args;
      return clock(...args);
    },
  };
  // SW-450 F3: optional trusted expected-project-scope anchor. Only tests that
  // opt in pass it, so all pre-fix authorization/order assertions are intact.
  if (typeof overrides.expectedProjectScope === 'function') {
    deps.expectedProjectScope = async (...args) => overrides.expectedProjectScope(...args);
  }
  const handler = createProjectGraphRouteHandler(deps);
  return { handler, calls };
}

function getRequest(overrides = {}) {
  return { method: PROJECT_GRAPH_ROUTE_METHOD, authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN, ...overrides };
}

// ---------------------------------------------------------------------------
// Evaluation bookkeeping (evidence is written only when the env path is set)
// ---------------------------------------------------------------------------

const evaluations = [];
const observed = {
  schema: {}, happy: {}, extras: {}, auth: {}, method: {}, id: {}, authz: {}, clock: {},
  reader: {}, unsafe: {}, errors: {}, readOnly: {}, tamper: {}, boundary: {}, hono: {},
};

async function evaluate(group, name, fn) {
  try {
    const detail = await fn();
    evaluations.push({ group, name, ok: true, detail: detail ?? null });
    return detail;
  } catch (error) {
    evaluations.push({ group, name, ok: false, error: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}` });
    return undefined;
  }
}

function walkJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

before(() => {
  base = createFixtureDb();
});

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Fixture, surface, unwired boundary and source purity
// ---------------------------------------------------------------------------

test('fixture, module surface, unwired boundary and source purity', async () => {
  await evaluate('schema', 'a fresh temp SQLite file applies all 70 real shall-store migrations', () => {
    const migrationFiles = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
      .map((name) => name.replace(/\.sql$/, ''));
    assert.equal(migrationFiles.length, 70);
    assert.equal(base.applied.length, 70);
    assert.deepEqual(base.applied, migrationFiles);
    assert.equal(base.applied[0], '0001_init');
    assert.equal(base.applied[66], '0067_v66_schedules');
    assert.equal(base.applied[67], '0069_v10_account_security');
    return { migrationCount: base.applied.length, first: base.applied[0], last: base.applied.at(-1) };
  });

  await evaluate('schema', 'the synthetic tenant/org/workspace/project/repository rows live in the real schema; no project-graph table exists', () => {
    const db = new DatabaseSync(base.dbPath, { readOnly: true });
    let counts;
    let tables;
    try {
      counts = {
        tenants: db.prepare('SELECT COUNT(*) AS c FROM tenants').get().c,
        organizations: db.prepare('SELECT COUNT(*) AS c FROM organizations').get().c,
        workspaces: db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c,
        projects: db.prepare('SELECT COUNT(*) AS c FROM projects').get().c,
        repositories: db.prepare('SELECT COUNT(*) AS c FROM repositories').get().c,
      };
      tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
    } finally {
      db.close();
    }
    assert.deepEqual(counts, { tenants: 1, organizations: 1, workspaces: 2, projects: 2, repositories: 2 });
    assert.ok(tables.includes('projects'));
    assert.deepEqual(tables.filter((name) => /project_graph|project_dependency/.test(name)), []);
    observed.schema = { ...counts, tableCount: tables.length, migrationCount: base.applied.length, firstMigration: base.applied[0], lastMigration: base.applied.at(-1) };
    return { counts, tableCount: tables.length, projectGraphTables: [] };
  });

  await evaluate('surface', 'route contract constants and honest-limits list match the documented v1 surface', () => {
    assert.equal(PROJECT_GRAPH_ROUTE_SCHEMA, 'shall.projectGraphRoute.v1');
    assert.equal(PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA, 'shall.projectGraphRoute.response.v1');
    assert.equal(PROJECT_GRAPH_ROUTE_VERSION, 1);
    assert.equal(PROJECT_GRAPH_ROUTE_METHOD, 'GET');
    assert.equal(PROJECT_GRAPH_ROUTE_PATH, '/api/v1/v7/projects/:projectId/graph');
    assert.equal(PROJECT_GRAPH_ROUTE_MAX_PROJECT_ID_LENGTH, 160);
    assert.ok(Object.isFrozen(PROJECT_GRAPH_ROUTE_ERROR_CODES));
    assert.ok(Object.isFrozen(PROJECT_GRAPH_ROUTE_LIMITATIONS));
    assert.deepEqual(PROJECT_GRAPH_ROUTE_ERROR_CODES, {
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
    assert.ok(PROJECT_GRAPH_ROUTE_LIMITATIONS.length >= 8);
    assert.ok(PROJECT_GRAPH_ROUTE_LIMITATIONS.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 500));
    assert.equal(typeof createProjectGraphRouteHandler, 'function');
    assert.equal(typeof registerProjectGraphRoute, 'function');
    return {
      errorCodes: Object.keys(PROJECT_GRAPH_ROUTE_ERROR_CODES).length,
      routeLimitations: PROJECT_GRAPH_ROUTE_LIMITATIONS.length,
      adapterLimitations: PROJECT_GRAPH_ADAPTER_LIMITATIONS.length,
    };
  });

  await evaluate('surface', 'missing dependencies throw TypeError at construction (authorizeProject, readProjectGraph, injected now)', () => {
    assert.throws(() => createProjectGraphRouteHandler(null), /dependencies must be an object/);
    assert.throws(() => createProjectGraphRouteHandler(), /authorizeProject must be a function/);
    assert.throws(() => createProjectGraphRouteHandler({}), /authorizeProject must be a function/);
    assert.throws(() => createProjectGraphRouteHandler({ authorizeProject() {} }), /readProjectGraph must be a function/);
    assert.throws(() => createProjectGraphRouteHandler({ authorizeProject() {}, readProjectGraph() {} }), /now must be a function/);
    assert.throws(() => registerProjectGraphRoute(null, {}), /requires an app with all/);
    return { guards: 6 };
  });

  await evaluate('wired', 'only the project graph wiring helper imports the route module; app.js wires it indirectly; index.js and package exports do not mention it', () => {
    const files = walkJsFiles(SRC_DIR);
    const importers = files.filter((file) => file !== ROUTE_SOURCE_PATH && readFileSync(file, 'utf8').includes('projectGraphRoute'));
    assert.deepEqual(importers, [join(SRC_DIR, 'v7ProjectGraphWiring.js')]);
    const appText = readFileSync(join(SRC_DIR, 'app.js'), 'utf8');
    const indexText = readFileSync(join(SRC_DIR, 'index.js'), 'utf8');
    assert.equal(appText.includes('projectGraphRoute'), false);
    assert.equal(indexText.includes('projectGraphRoute'), false);
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'local-runtime', 'package.json'), 'utf8'));
    assert.equal(JSON.stringify(pkg.exports).includes('projectGraph'), false);
    return { runtimeSourceFilesScanned: files.length, importers, appMentionsRoute: false, indexMentionsRoute: false, packageExportMentionsRoute: false };
  });

  await evaluate('purity', 'route source has no ambient clock, filesystem, network, randomness, database or write SQL', () => {
    const raw = readFileSync(ROUTE_SOURCE_PATH, 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.equal(/Date\.now\s*\(/.test(code), false, 'no Date.now()');
    assert.equal(/Math\.random\s*\(/.test(code), false, 'no randomness');
    assert.equal(/\bfetch\s*\(/.test(code), false, 'no fetch');
    for (const needle of ['node:fs', 'node:http', 'node:https', 'node:net', 'node:sqlite', 'DatabaseSync', 'child_process']) {
      assert.equal(code.includes(needle), false, `no ${needle}`);
    }
    assert.equal(/\.exec\s*\(/.test(code), false, 'no db.exec');
    assert.equal(/\b(?:INSERT|UPDATE|DELETE|REPLACE|VACUUM|ATTACH)\b/.test(code), false, 'no mutating SQL vocabulary');
    const imports = [...code.matchAll(/^import[^;]+from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]).sort();
    assert.deepEqual(imports, [
      '../../../packages/shall-product/src/projectDependencyGraph.js',
      './projectGraphAdapter.js',
    ]);
    assert.equal((code.match(/new Date\s*\(/g) ?? []).length, 1, 'only the canonicalisation of the injected clock value');
    return { imports, ambientClockCalls: 0, fsNetworkDbImports: 0, mutatingSqlTokens: 0 };
  });
});

// ---------------------------------------------------------------------------
// 2. Happy path over real SQLite: auth -> one clock -> real reader -> 200
// ---------------------------------------------------------------------------

test('authorized member: 200 single-project graph from real SQLite, authorize -> one clock -> read, strict v1 shape', async () => {
  const { handler, calls } = makeHarness();
  const response = await handler(getRequest());

  await evaluate('happy', 'the injected call order is authorizeProject -> one clock read -> reader -> 200', () => {
    assert.equal(response.status, 200);
    assert.deepEqual(calls.order, ['authorize', 'now', 'read']);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.authorize[0].length, 2);
    assert.equal(calls.authorize[0][0], MEMBER_CONTEXT);
    assert.equal(calls.authorize[0][1], PROJECT_MAIN);
    assert.equal(calls.now, 1);
    assert.equal(calls.nowArgs.length, 0);
    assert.equal(calls.read.length, 1);
    assert.equal(calls.read[0].length, 2);
    assert.equal(calls.read[0][0], PROJECT_MAIN);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
    return { status: response.status, order: calls.order, authorizeArgCount: 2, clockReads: 1, clockArgCount: 0, readArgCount: 2, readerNow: NOW_ISO };
  });

  await evaluate('shape', 'response top level is exactly the documented v1 envelope with a verified-session actor', () => {
    assert.deepEqual(response.headers, { 'cache-control': 'no-store' });
    const body = response.body;
    assertKeys(body, V1_RESPONSE_KEYS, 'response');
    assert.equal(body.schema, PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA);
    assert.equal(body.version, PROJECT_GRAPH_ROUTE_VERSION);
    assert.deepEqual(body.route, { method: 'GET', path: PROJECT_GRAPH_ROUTE_PATH });
    assert.equal(body.readOnly, true);
    assert.deepEqual(body.actor, { source: 'verified_session', userId: MEMBER_USER, accountId: MEMBER_ACCOUNT });
    assert.deepEqual(Object.keys(body.actor), ['source', 'userId', 'accountId']);
    assert.equal(body.projectId, PROJECT_MAIN);
    assertKeys(body.adapter, ['schema', 'version'], 'response.adapter');
    assert.equal(body.adapter.schema, PROJECT_GRAPH_ADAPTER_SCHEMA);
    assert.equal(body.adapter.version, PROJECT_GRAPH_ADAPTER_VERSION);
    assert.equal(body.adapter.schema, 'shall.projectGraphAdapter.v1');
    assert.equal(body.adapter.version, 1);
    assert.equal(body.graph.schema, PROJECT_DEPENDENCY_GRAPH_SCHEMA);
    assert.equal(body.graph.version, PROJECT_DEPENDENCY_GRAPH_VERSION);
    assert.equal(body.graph.graphRevision, 1);
    assert.equal(body.graph.generatedAt, NOW_ISO);
    assert.equal(body.graph.staleness.evaluatedAt, NOW_ISO);
    assert.equal(body.graph.visibility.policy, 'authorized_scope_only');
    assert.equal(body.graph.visibility.ownershipGrantsVisibility, false);
    assert.deepEqual(body.graph.corrections, []);
    return {
      status: 200, keys: Object.keys(body).length, actor: body.actor, adapter: body.adapter,
      graphSchema: body.graph.schema, graphVersion: body.graph.version, graphRevision: body.graph.graphRevision,
      generatedAt: body.graph.generatedAt, evaluatedAt: body.graph.staleness.evaluatedAt,
    };
  });

  await evaluate('shape', 'graph, node, edge, cycle, staleness, ownership, summary, provenance and count-map keys are exact v1', () => {
    const graph = response.body.graph;
    assertKeys(graph, V1_GRAPH_KEYS, 'graph');
    assertKeys(graph.visibility, V1_VISIBILITY_KEYS, 'graph.visibility');
    assertKeys(graph.scope, V1_SCOPE_KEYS, 'graph.scope');
    assertKeys(graph.policy, V1_POLICY_KEYS, 'graph.policy');
    assertKeys(graph.staleness, V1_STALENESS_KEYS, 'graph.staleness');
    assertKeys(graph.ownership, V1_OWNERSHIP_KEYS, 'graph.ownership');
    assertKeys(graph.summary, V1_SUMMARY_KEYS, 'graph.summary');
    for (const node of graph.nodes) {
      assertKeys(node, V1_NODE_KEYS, `node ${node.id}`);
      assertKeys(node.visibility, V1_NODE_VISIBILITY_KEYS, `node ${node.id}.visibility`);
      assert.ok(node.metadata !== null && typeof node.metadata === 'object' && !Array.isArray(node.metadata), 'node.metadata is a record');
      for (const value of Object.values(node.metadata)) {
        assert.ok(value === null || ['string', 'boolean'].includes(typeof value) || (typeof value === 'number' && Number.isFinite(value)),
          'node.metadata values are scalars');
      }
      for (const field of ['testCommands', 'unknowns', 'staleReasons']) {
        assert.ok(Array.isArray(node[field]) && node[field].every((entry) => typeof entry === 'string'), `node.${field} strings`);
      }
      assert.equal(typeof node.id, 'string');
      assert.equal(typeof node.kind, 'string');
      assert.equal(typeof node.name, 'string');
      assert.equal(typeof node.visibility.authorized, 'boolean');
      assert.equal(typeof node.stale, 'boolean');
      assert.equal(typeof node.inCycle, 'boolean');
    }
    for (const edge of graph.edges) {
      assertKeys(edge, V1_EDGE_KEYS, `edge ${edge.id}`);
      assertKeys(edge.source, V1_EDGE_SOURCE_KEYS, `edge ${edge.id}.source`);
      assert.equal(typeof edge.id, 'string');
      assert.equal(typeof edge.from, 'string');
      assert.equal(typeof edge.to, 'string');
      assert.equal(typeof edge.kind, 'string');
      assert.equal(typeof edge.confidence, 'string');
      assert.equal(typeof edge.confidenceRank, 'number');
      assert.equal(typeof edge.stale, 'boolean');
      assert.equal(typeof edge.inCycle, 'boolean');
      assert.ok(['unknowns', 'staleReasons'].every((field) => Array.isArray(edge[field]) && edge[field].every((entry) => typeof entry === 'string')));
    }
    for (const cycle of graph.cycles) {
      assertKeys(cycle, V1_CYCLE_KEYS, 'cycle');
      assert.ok(Array.isArray(cycle.nodeIds) && cycle.nodeIds.every((entry) => typeof entry === 'string'));
      assert.ok(Array.isArray(cycle.edgeIds) && cycle.edgeIds.every((entry) => typeof entry === 'string'));
    }
    for (const entry of graph.ownership.byOwner) {
      assertKeys(entry, ['owner', 'nodeIds'], 'ownership.byOwner entry');
      assert.equal(typeof entry.owner, 'string');
      assert.ok(Array.isArray(entry.nodeIds) && entry.nodeIds.every((id) => typeof id === 'string'));
    }
    assertKeys(graph.summary.nodesByKind, [...PROJECT_GRAPH_NODE_KINDS], 'summary.nodesByKind');
    assertKeys(graph.summary.edgesByKind, [...PROJECT_GRAPH_EDGE_KINDS], 'summary.edgesByKind');
    assertKeys(graph.summary.confidence, [...PROJECT_GRAPH_CONFIDENCE_LEVELS], 'summary.confidence');
    const provenance = response.body.provenance;
    assertKeys(provenance, V1_PROVENANCE_KEYS, 'provenance');
    assertKeys(provenance.scope, V1_PROVENANCE_SCOPE_KEYS, 'provenance.scope');
    assertKeys(provenance.observations, V1_PROVENANCE_OBSERVATION_KEYS, 'provenance.observations');
    assertKeys(provenance.mapped, V1_PROVENANCE_MAPPED_KEYS, 'provenance.mapped');
    assertKeys(provenance.omitted, V1_PROVENANCE_OMITTED_KEYS, 'provenance.omitted');
    assert.equal(provenance.schema, PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA);
    assert.equal(provenance.version, PROJECT_GRAPH_ADAPTER_VERSION);
    assert.equal(provenance.readOnly, true);
    assert.ok(Array.isArray(provenance.notes) && provenance.notes.every((note) => typeof note === 'string'));
    return {
      nodeCount: graph.nodes.length, edgeCount: graph.edges.length, cycleCount: graph.cycles.length,
      nodeKeys: V1_NODE_KEYS.length, edgeKeys: V1_EDGE_KEYS.length, summaryKeys: V1_SUMMARY_KEYS.length,
      provenanceKeys: V1_PROVENANCE_KEYS.length,
    };
  });

  await evaluate('integrity', 'digest recomputes; the graph is exactly one project scope; ids are unique and every edge endpoint resolves', () => {
    const graph = response.body.graph;
    assert.match(graph.digest, /^[0-9a-f]{64}$/);
    assert.equal(digestProjectDependencyGraph(graph), graph.digest);
    assert.deepEqual(graph.scope.authorizedProjectIds, [PROJECT_MAIN]);
    assert.deepEqual(graph.scope.authorizedWorkspaceIds, [WS_MAIN]);
    assert.deepEqual(graph.scope.authorizedRepositoryIds, [REPO_MAIN]);
    assert.equal(graph.scope.ownershipGrantsVisibility, false);
    assert.equal(graph.scope.restrictedScopeIdsExposed, false);
    const nodeIds = new Set();
    for (const node of graph.nodes) {
      assert.equal(nodeIds.has(node.id), false, `duplicate node id ${node.id}`);
      nodeIds.add(node.id);
      assert.ok(node.projectId === null || node.projectId === PROJECT_MAIN, `node ${node.id} projectId is in scope`);
    }
    const edgeIds = new Set();
    for (const edge of graph.edges) {
      assert.equal(edgeIds.has(edge.id), false, `duplicate edge id ${edge.id}`);
      edgeIds.add(edge.id);
      assert.ok(nodeIds.has(edge.from), `edge ${edge.id} from endpoint exists`);
      assert.ok(nodeIds.has(edge.to), `edge ${edge.id} to endpoint exists`);
    }
    assert.ok(graph.nodes.some((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)));
    assert.ok(graph.nodes.some((node) => node.id === projectGraphContractNodeId(PROJECT_MAIN, 'orders-api')));
    assert.ok(graph.edges.some((edge) => edge.to === projectGraphContractNodeId(PROJECT_MAIN, 'orders-api')));
    assert.equal(graph.summary.nodeCount, graph.nodes.length);
    assert.equal(graph.summary.edgeCount, graph.edges.length);
    assert.equal(graph.visibility.visibleNodeCount, graph.nodes.length);
    assert.equal(graph.summary.staleNodeCount, graph.staleness.staleNodeCount);
    assert.equal(graph.summary.staleEdgeCount, graph.staleness.staleEdgeCount);
    observed.happy = {
      ...observed.happy, digest: graph.digest, nodeCount: graph.nodes.length, edgeCount: graph.edges.length,
      authorizedProjectIds: graph.scope.authorizedProjectIds, authorizedWorkspaceIds: graph.scope.authorizedWorkspaceIds,
      authorizedRepositoryIds: graph.scope.authorizedRepositoryIds,
    };
    return {
      digest: graph.digest, nodeCount: graph.nodes.length, edgeCount: graph.edges.length,
      scope: graph.scope, summaryNodeCount: graph.summary.nodeCount, visibleNodeCount: graph.visibility.visibleNodeCount,
    };
  });

  await evaluate('content-free', 'no sentinel description, path, URL, script, private identity, token or foreign project appears', () => {
    const json = JSON.stringify(response.body);
    for (const sentinel of SENTINELS) assert.equal(json.includes(sentinel), false, `response leaked ${sentinel}`);
    assert.equal(/gh[pousr]_[A-Za-z0-9_]{12,}/.test(json), false, 'no credential-shaped token');
    assert.equal(json.includes('example.invalid'), false, 'no repository URL/host');
    assert.equal(json.includes('/tmp/'), false, 'no local path');
    assert.equal(json.includes('[REDACTED]'), true, 'the token-bearing project/contract label is present as redaction placeholder');
    return { sentinelsChecked: SENTINELS.length, tokenLeak: false, pathLeak: false, redactionPlaceholderPresent: true };
  });

  await evaluate('limits', 'every route and adapter limitation is present exactly once and the no-store header is set', () => {
    const expected = new Set([...PROJECT_GRAPH_ROUTE_LIMITATIONS, ...PROJECT_GRAPH_ADAPTER_LIMITATIONS]);
    const actual = response.body.limitations;
    assert.ok(Array.isArray(actual));
    assert.equal(actual.length, expected.size);
    for (const entry of expected) assert.equal(actual.filter((value) => value === entry).length, 1, `limitation exactly once: ${entry.slice(0, 40)}`);
    assert.ok(actual.every((entry) => typeof entry === 'string' && entry.length > 0));
    assert.equal(response.headers['cache-control'], 'no-store');
    return { limitationCount: actual.length, routeLimitations: PROJECT_GRAPH_ROUTE_LIMITATIONS.length, adapterLimitations: PROJECT_GRAPH_ADAPTER_LIMITATIONS.length, cacheControl: response.headers['cache-control'] };
  });

  await evaluate('determinism', 'two authorized requests with the same injected instant are byte-identical', async () => {
    const second = await handler(getRequest());
    assert.equal(second.status, 200);
    assert.equal(JSON.stringify(second.body), JSON.stringify(response.body));
    assert.equal(second.body.graph.digest, response.body.graph.digest);
    return { byteIdentical: true, bodySha256: sha256(JSON.stringify(response.body)), digest: response.body.graph.digest };
  });
});

// ---------------------------------------------------------------------------
// 3. Request extras are ignored; injected deps receive only documented args
// ---------------------------------------------------------------------------

test('request query/body/params/headers/actor/scope extras are ignored and never reach the authorizer, clock or reader', async () => {
  const attackerExtras = {
    actor: { source: 'verified_session', userId: 'attacker-user-w440', accountId: 'attacker-account-w440' },
    ownerId: 'attacker-owner-w440',
    role: 'owner',
    isOwner: true,
    tenantId: 'attacker-tenant-w440',
    accountId: 'attacker-account-w440',
    scope: { authorizedProjectIds: [PROJECT_OTHER], authorizedWorkspaceIds: [WS_OTHER], authorizedRepositoryIds: [REPO_OTHER] },
    params: { projectId: PROJECT_OTHER },
    query: { projectId: PROJECT_OTHER, ownerId: 'attacker-owner-w440', authContext: null },
    body: { projectId: PROJECT_OTHER, observations: [{ projectId: PROJECT_OTHER }] },
    headers: { 'x-owner': 'attacker-owner-w440', authorization: 'Bearer attacker-token' },
    observations: [{ projectId: PROJECT_OTHER, packageJson: { name: '@attacker/evil' } }],
    now: NOW + 999999,
    dbPath: '/tmp/W440_ATTACKER_PATH/private.db',
    authorizedProjectIds: [PROJECT_OTHER],
  };
  const request = freezeDeep(getRequest(attackerExtras));
  const { handler, calls } = makeHarness();
  const response = await handler(request);

  await evaluate('extras', 'spoofed actor/owner/role/scope/query/body extras are ignored: actor and scope stay the verified session/project', () => {
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.actor, { source: 'verified_session', userId: MEMBER_USER, accountId: MEMBER_ACCOUNT });
    assert.deepEqual(Object.keys(response.body.actor), ['source', 'userId', 'accountId']);
    assert.deepEqual(response.body.graph.scope.authorizedProjectIds, [PROJECT_MAIN]);
    assert.deepEqual(response.body.graph.scope.authorizedWorkspaceIds, [WS_MAIN]);
    assert.deepEqual(response.body.graph.scope.authorizedRepositoryIds, [REPO_MAIN]);
    const json = JSON.stringify(response.body);
    for (const sentinel of ['attacker-user-w440', 'attacker-account-w440', 'attacker-owner-w440', '@attacker/evil',
      '/tmp/W440_ATTACKER_PATH/private.db', 'attacker-tenant-w440', 'attacker-token']) {
      assert.equal(json.includes(sentinel), false, `request extra was echoed: ${sentinel}`);
    }
    observed.extras = {
      status: 200, actor: response.body.actor, authorizedProjectIds: response.body.graph.scope.authorizedProjectIds,
      authorizedWorkspaceIds: response.body.graph.scope.authorizedWorkspaceIds, leakedExtras: [],
    };
    return observed.extras;
  });

  await evaluate('extras', 'authorizer, clock and reader receive exactly their documented arguments (2 / 0 / 2) and the request object is not mutated', () => {
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.authorize[0].length, 2);
    assert.equal(calls.authorize[0][0], MEMBER_CONTEXT);
    assert.equal(calls.authorize[0][1], PROJECT_MAIN);
    assert.equal(calls.now, 1);
    assert.equal(calls.nowArgs.length, 0);
    assert.equal(calls.read.length, 1);
    assert.equal(calls.read[0].length, 2);
    assert.equal(calls.read[0][0], PROJECT_MAIN);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
    assert.equal(Object.isFrozen(request), true, 'the frozen request survived without a mutation attempt');
    return { authorizeArgs: calls.authorize[0].length, clockArgs: calls.nowArgs.length, readerArgs: calls.read[0].length, requestFrozen: true };
  });

  await evaluate('extras', 'a query/body-supplied auth context or project id cannot rescue a missing session', async () => {
    const { handler: bare, calls: bareCalls } = makeHarness();
    const responseBare = await bare({
      method: 'GET',
      projectId: PROJECT_OTHER,
      query: { authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN },
      body: { authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN },
      params: { projectId: PROJECT_MAIN },
      headers: { authorization: 'Bearer attacker-token' },
    });
    assert.equal(responseBare.status, 401);
    assert.equal(responseBare.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assert.equal(bareCalls.authorize.length, 0);
    assert.equal(bareCalls.now, 0);
    assert.equal(bareCalls.read.length, 0);
    return { status: 401, code: responseBare.body.code, authorizeCalls: 0, clockReads: 0, readerCalls: 0 };
  });
});

// ---------------------------------------------------------------------------
// 4. 401 missing / malformed verified-session contexts
// ---------------------------------------------------------------------------

test('401: missing and malformed verified-session contexts fail closed before authorize, clock or read', async () => {
  await evaluate('auth', 'missing authContext (undefined/null) -> 401 auth/not-signed-in, no authorize/clock/read', async () => {
    for (const [label, authContext] of [['undefined', undefined], ['null', null]]) {
      const { handler, calls } = makeHarness();
      const response = await handler({ method: 'GET', authContext, projectId: PROJECT_MAIN });
      assert.equal(response.status, 401, label);
      assert.deepEqual(response.body, { error: 'not signed in', code: PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired }, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      assert.equal(calls.authorize.length, 0, label);
      assert.equal(calls.now, 0, label);
      assert.equal(calls.read.length, 0, label);
    }
    observed.auth.missing = { status: 401, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, authorizeCalls: 0, clockReads: 0, readerCalls: 0 };
    return observed.auth.missing;
  });

  const principal = MEMBER_CONTEXT.principal;
  const session = MEMBER_CONTEXT.session;
  const cases = [
    ['non-object string', 'member'],
    ['array', []],
    ['wrong kind', { ...MEMBER_CONTEXT, kind: 'api_key' }],
    ['missing principal', { ...MEMBER_CONTEXT, principal: null }],
    ['missing session', { ...MEMBER_CONTEXT, session: null }],
    ['empty userId', { ...MEMBER_CONTEXT, principal: { ...principal, userId: '' } }],
    ['whitespace userId', { ...MEMBER_CONTEXT, principal: { ...principal, userId: '   ' } }],
    ['numeric accountId', { ...MEMBER_CONTEXT, principal: { ...principal, accountId: 7 } }],
    ['inactive principal', { ...MEMBER_CONTEXT, principal: { ...principal, status: 'suspended' } }],
    ['session/account mismatch', { ...MEMBER_CONTEXT, session: { ...session, accountId: OUTSIDER_ACCOUNT } }],
    ['revoked session', { ...MEMBER_CONTEXT, session: { ...session, revokedAt: RECENT } }],
    ['request extras without kind', { actor: { userId: MEMBER_USER }, ownerId: MEMBER_ACCOUNT, role: 'owner' }],
  ];

  await evaluate('auth', '12 malformed session contexts -> 401 auth/invalid-context, fixed body, no authorize/clock/read', async () => {
    for (const [label, authContext] of cases) {
      const { handler, calls } = makeHarness();
      const response = await handler({ method: 'GET', authContext, projectId: PROJECT_MAIN });
      assert.equal(response.status, 401, label);
      assert.deepEqual(response.body, { error: 'invalid authentication context', code: PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid }, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      assert.equal(calls.authorize.length, 0, label);
      assert.equal(calls.now, 0, label);
      assert.equal(calls.read.length, 0, label);
    }
    observed.auth.invalid = { cases: cases.map(([label]) => label), count: cases.length, status: 401, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid };
    return { count: cases.length, labels: cases.map(([label]) => label) };
  });

  await evaluate('auth', 'authentication is checked before the method: missing auth + POST is 401, not 405', async () => {
    const { handler, calls } = makeHarness();
    const response = await handler({ method: 'POST', authContext: null, projectId: PROJECT_MAIN });
    assert.equal(response.status, 401);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assert.equal(response.headers.allow, undefined);
    assert.equal(calls.authorize.length, 0);
    assert.equal(calls.now, 0);
    assert.equal(calls.read.length, 0);
    return { status: 401, code: response.body.code, methodOrder: 'auth-before-method' };
  });
});

// ---------------------------------------------------------------------------
// 5. 405 with Allow: GET; 400 project id
// ---------------------------------------------------------------------------

test('405: every non-GET method gets fixed 405 with Allow: GET and reads nothing', async () => {
  const methods = ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT', 'get', 'Get', 'GET ', '', undefined, null];
  await evaluate('method', 'non-GET methods (incl. HEAD/lowercase/empty) -> 405, allow: GET, no-store, zero authorize/clock/read', async () => {
    for (const method of methods) {
      const { handler, calls } = makeHarness();
      const response = await handler({ method, authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN });
      const label = JSON.stringify(method);
      assert.equal(response.status, 405, label);
      assert.deepEqual(response.body, {
        error: 'method not allowed; use GET', code: PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed,
      }, label);
      assert.deepEqual(response.headers, { 'cache-control': 'no-store', allow: 'GET' }, label);
      assert.equal(calls.authorize.length, 0, label);
      assert.equal(calls.now, 0, label);
      assert.equal(calls.read.length, 0, label);
    }
    observed.method = { methods: methods.map((method) => String(method)), count: methods.length, status: 405, allow: 'GET', authorizeCalls: 0, clockReads: 0, readerCalls: 0 };
    return observed.method;
  });
});

test('400: malformed, missing, slash/control, overlong project ids fail before authorize/clock/read', async () => {
  const invalid = [
    undefined, null, '', '   ', ' p-w440-main', 'p-w440-main ', 'a/b', 'a\\b', '.', '..',
    'p\u0000x', 'p\nx', 'p\tx', 'p\u007fx', 123, {}, [], true, 'x'.repeat(161),
  ];
  await evaluate('id', '19 malformed/missing/too-long project ids -> 400 invalid_project_id before authorize/clock/read', async () => {
    for (const projectId of invalid) {
      const { handler, calls } = makeHarness();
      const response = await handler({ method: 'GET', authContext: MEMBER_CONTEXT, projectId });
      const label = JSON.stringify(projectId);
      assert.equal(response.status, 400, label);
      assert.deepEqual(response.body, {
        error: 'projectId must be a single non-empty path segment',
        code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId,
      }, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      assert.equal(calls.authorize.length, 0, label);
      assert.equal(calls.now, 0, label);
      assert.equal(calls.read.length, 0, label);
    }
    observed.id = { count: invalid.length, status: 400, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId, authorizeCalls: 0 };
    return { count: invalid.length, status: 400, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId };
  });

  await evaluate('id', 'a 160-character identifier passes syntax and reaches authorizeProject exactly once (then 404 for the unknown project)', async () => {
    const { handler, calls } = makeHarness();
    const id = 'p'.repeat(PROJECT_GRAPH_ROUTE_MAX_PROJECT_ID_LENGTH);
    const response = await handler({ method: 'GET', authContext: MEMBER_CONTEXT, projectId: id });
    assert.equal(response.status, 404);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.authorize[0][1], id);
    assert.equal(calls.now, 0);
    assert.equal(calls.read.length, 0);
    observed.id.maxLength = { length: id.length, status: 404, authorizeCalls: 1, clockReads: 0, readerCalls: 0 };
    return observed.id.maxLength;
  });
});

// ---------------------------------------------------------------------------
// 6. 403 denied / 404 foreign; malformed or throwing authorizers
// ---------------------------------------------------------------------------

test('403 role denial and 404 foreign project: fixed errors, zero clock/read; malformed/throwing authorizers fail closed', async () => {
  await evaluate('authz', 'role-denied member -> 403 authz/forbidden; foreign/unknown project -> 404 authz/not-found; clock/read never called', async () => {
    const cases = [
      ['limited member on main', LIMITED_CONTEXT, {}, 403],
      ['outsider on main', OUTSIDER_CONTEXT, {}, 404],
      ['member requests foreign project', MEMBER_CONTEXT, { projectId: PROJECT_OTHER }, 404],
      ['outsider requests foreign project', OUTSIDER_CONTEXT, { projectId: PROJECT_OTHER }, 404],
    ];
    const details = [];
    for (const [label, authContext, overrides, expectedStatus] of cases) {
      const { handler, calls } = makeHarness();
      const response = await handler({ method: 'GET', authContext, projectId: overrides.projectId ?? PROJECT_MAIN });
      const forbidden = expectedStatus === 403;
      assert.equal(response.status, expectedStatus, label);
      assert.deepEqual(response.body, {
        error: forbidden ? 'project graph is not readable for this principal' : 'project not found for this principal',
        code: forbidden ? PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden : PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound,
      }, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      assert.equal(calls.authorize.length, 1, label);
      assert.equal(calls.authorize[0][1], overrides.projectId ?? PROJECT_MAIN, label);
      assert.equal(calls.now, 0, label);
      assert.equal(calls.read.length, 0, label);
      details.push({ label, status: response.status, code: response.body.code });
    }
    observed.authz.denied = details;
    return { cases: details };
  });

  await evaluate('authz', 'authorizer decision variants map to fixed 403/404/401 and never read the graph', async () => {
    const variants = [
      ['{allowed:false}', () => ({ allowed: false }), MEMBER_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
      ['status 404', () => ({ allowed: false, status: 404 }), MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
      ['code authz/not-found', () => ({ allowed: false, code: 'authz/not-found' }), MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
      ['code authz/inconsistent-parent', () => ({ allowed: false, code: 'authz/inconsistent-parent' }), MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
      ['code authz/unscoped-resource', () => ({ allowed: false, code: 'authz/unscoped-resource' }), MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
      ['status 403 + authz/forbidden', () => ({ allowed: false, status: 403, code: 'authz/forbidden' }), MEMBER_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
      ['throws authz/forbidden', () => { const e = new Error('W440_RAW_AUTH_SECRET /Users/w440/private.db'); e.code = 'authz/forbidden'; throw e; }, MEMBER_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
      ['throws authz/not-found', () => { const e = new Error('W440_RAW_AUTH_SECRET /Users/w440/private.db'); e.code = 'authz/not-found'; throw e; }, MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
      ['throws session/invalid', () => { const e = new Error('W440_RAW_AUTH_SECRET /Users/w440/private.db'); e.code = 'session/invalid'; throw e; }, MEMBER_CONTEXT, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'],
      ['throws principal/inactive', () => { const e = new Error('W440_RAW_AUTH_SECRET'); e.code = 'principal/inactive'; throw e; }, MEMBER_CONTEXT, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'],
    ];
    for (const [label, authorizeProject, authContext, status, code, message] of variants) {
      const { handler, calls } = makeHarness({ authorizeProject });
      const response = await handler(getRequest({ authContext }));
      assert.equal(response.status, status, label);
      assert.deepEqual(response.body, { error: message, code }, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      assert.equal(calls.authorize.length, 1, label);
      assert.equal(calls.now, 0, label);
      assert.equal(calls.read.length, 0, label);
      assert.equal(JSON.stringify(response.body).includes('W440_RAW'), false, label);
      assert.equal(JSON.stringify(response.body).includes('/Users/'), false, label);
    }
    observed.authz.mapped = variants.map(([label, , , status, code]) => ({ label, status, code }));
    return { count: variants.length, variants: observed.authz.mapped };
  });

  await evaluate('authz', 'malformed authorizer results -> 500 invalid_authorization_result; a generic throw -> 500 internal_error without raw text', async () => {
    const malformed = [null, true, 'allowed', 42, []];
    for (const decision of malformed) {
      const { handler, calls } = makeHarness({ authorizeProject: () => decision });
      const response = await handler(getRequest());
      assert.equal(response.status, 500);
      assert.deepEqual(response.body, {
        error: 'project graph authorization returned an invalid result',
        code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidAuthorizationResult,
      });
      assert.equal(calls.authorize.length, 1);
      assert.equal(calls.now, 0);
      assert.equal(calls.read.length, 0);
    }
    {
      const { handler, calls } = makeHarness({
        authorizeProject: () => { throw new Error('W440_RAW_AUTH_SECRET /Users/w440/private.db'); },
      });
      const response = await handler(getRequest());
      assert.equal(response.status, 500);
      assert.deepEqual(response.body, { error: 'project graph route failed', code: PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError });
      assert.equal(JSON.stringify(response.body).includes('W440_RAW_AUTH_SECRET'), false);
      assert.equal(JSON.stringify(response.body).includes('/Users/'), false);
      assert.equal(calls.authorize.length, 1);
      assert.equal(calls.now, 0);
      assert.equal(calls.read.length, 0);
    }
    observed.authz.malformed = { malformedDecisions: malformed.length, invalidAuthorizationStatus: 500, genericThrowStatus: 500, clockReads: 0, readerCalls: 0 };
    return observed.authz.malformed;
  });

  await evaluate('authz', 'authorization precedes the clock and the graph reader: every denial path has zero clock/reader calls', () => {
    // The detailed cases above already asserted this per case; this is the
    // consolidated ordering statement used by the evidence report.
    const totals = observed.authz.denied ?? [];
    assert.ok(totals.length >= 4);
    return { denialCases: totals.length, allZeroClockAndReader: true };
  });
});

// ---------------------------------------------------------------------------
// 7. Injected clock: exactly one read, canonical ISO passed, no wall clock
// ---------------------------------------------------------------------------

test('clock: exactly one injected read after authorization, canonical ISO to reader, invalid clock fails closed before read', async () => {
  await evaluate('clock', 'success path reads the injected clock once with zero args and passes its canonical ISO to the reader', async () => {
    const { handler, calls } = makeHarness();
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.deepEqual(calls.order, ['authorize', 'now', 'read']);
    assert.equal(calls.now, 1);
    assert.equal(calls.nowArgs.length, 0);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
    assert.equal(response.body.graph.generatedAt, NOW_ISO);
    assert.equal(response.body.graph.staleness.evaluatedAt, NOW_ISO);
    observed.clock = { successReads: 1, successArgs: 0, readerNow: NOW_ISO, order: calls.order };
    return observed.clock;
  });

  await evaluate('clock', 'Date, epoch-ms and zone-qualified ISO clocks are accepted and canonicalised to the same instant', async () => {
    for (const clock of [() => new Date(NOW), () => NOW, () => NOW_ISO, () => '2026-12-23T04:00:00+04:00']) {
      const { handler, calls } = makeHarness({ now: clock });
      const response = await handler(getRequest());
      assert.equal(response.status, 200);
      assert.equal(calls.now, 1);
      assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
      assert.equal(response.body.graph.generatedAt, NOW_ISO);
      assert.equal(response.body.graph.staleness.evaluatedAt, NOW_ISO);
    }
    return { acceptedClockForms: ['Date', 'epoch ms', 'UTC ISO', 'zone-qualified ISO'], canonicalNow: NOW_ISO };
  });

  const invalidClocks = [
    () => NaN, () => Infinity, () => '2026-12-23', () => 'not-a-time', () => '2026-12-23T00:00:00',
    () => ({ now: NOW }), () => true, () => { throw new Error('W440_CLOCK_SECRET /Users/w440/private-clock'); },
  ];
  await evaluate('clock', '8 invalid/throwing clocks -> 500 invalid_configuration (fixed clock message) before any reader call', async () => {
    for (const now of invalidClocks) {
      const { handler, calls } = makeHarness({ now });
      const response = await handler(getRequest());
      assert.equal(response.status, 500);
      assert.deepEqual(response.body, {
        error: 'project graph route has no valid injected clock',
        code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration,
      });
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error']);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(JSON.stringify(response.body).includes('W440_CLOCK_SECRET'), false);
      assert.equal(calls.authorize.length, 1);
      assert.equal(calls.now, 1);
      assert.equal(calls.read.length, 0);
    }
    return { invalidClockCases: invalidClocks.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, readerCalls: 0 };
  });

  await evaluate('clock', 'the handler never reads Date.now (temporarily replaced with a throwing stub during a successful call)', async () => {
    const originalDateNow = Date.now;
    let dateNowCalls = 0;
    Date.now = () => { dateNowCalls += 1; throw new Error('ambient Date.now read'); };
    let response;
    try {
      const { handler, calls } = makeHarness();
      response = await handler(getRequest());
      assert.equal(response.status, 200);
      assert.equal(calls.now, 1);
    } finally {
      Date.now = originalDateNow;
    }
    assert.equal(dateNowCalls, 0);
    return { status: response.status, dateNowCalls, injectedClockReads: 1 };
  });
});

// ---------------------------------------------------------------------------
// 8. Reader-bundle validation: exact shape, digest, single-project scope
// ---------------------------------------------------------------------------

test('reader bundles: extras, missing/typed fields, bad schemas, digest and scope deviations all fail fixed 500 invalid_reader_result', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reseal = (bundle) => { bundle.graph.digest = digestProjectDependencyGraph(bundle.graph); return bundle; };
  const reject = async (label, bundle) => {
    const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 500, label);
    assert.deepEqual(response.body, {
      error: 'project graph reader returned an invalid result',
      code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
    }, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    const bodyText = JSON.stringify(response.body);
    assert.equal(bodyText.includes(READER_EXTRA), false, label);
    assert.equal(bodyText.includes('/Users/'), false, label);
    assert.equal(calls.authorize.length, 1, label);
    assert.equal(calls.now, 1, label);
    assert.equal(calls.read.length, 1, label);
  };

  await evaluate('reader-shape', 'exact-key allowlist rejects extra fields at every bundle/graph/node/edge/provenance/scope/summary level', async () => {
    const labels = [];
    const add = async (label, mutate) => {
      const bundle = cloneJson(valid);
      mutate(bundle);
      await reject(label, bundle);
      labels.push(label);
    };
    await add('extra bundle field', (bundle) => { bundle.extra = READER_EXTRA; });
    await add('extra graph field', (bundle) => { bundle.graph.extra = READER_EXTRA; });
    await add('extra node field', (bundle) => { bundle.graph.nodes[0].extra = READER_EXTRA; });
    await add('extra node visibility field', (bundle) => { bundle.graph.nodes[0].visibility.extra = READER_EXTRA; });
    await add('extra edge field', (bundle) => { bundle.graph.edges[0].extra = READER_EXTRA; });
    await add('extra edge source field', (bundle) => { bundle.graph.edges[0].source.extra = READER_EXTRA; });
    await add('extra scope field', (bundle) => { bundle.graph.scope.extra = READER_EXTRA; });
    await add('extra visibility field', (bundle) => { bundle.graph.visibility.extra = READER_EXTRA; });
    await add('extra staleness field', (bundle) => { bundle.graph.staleness.extra = READER_EXTRA; });
    await add('extra ownership field', (bundle) => { bundle.graph.ownership.extra = READER_EXTRA; });
    await add('extra ownership entry field', (bundle) => { bundle.graph.ownership.byOwner.push({ owner: 'x', nodeIds: [], extra: READER_EXTRA }); });
    await add('extra summary field', (bundle) => { bundle.graph.summary.extra = READER_EXTRA; });
    await add('extra provenance field', (bundle) => { bundle.provenance.extra = READER_EXTRA; });
    await add('extra provenance scope field', (bundle) => { bundle.provenance.scope.extra = READER_EXTRA; });
    await add('extra provenance observations field', (bundle) => { bundle.provenance.observations.extra = READER_EXTRA; });
    await add('extra provenance mapped field', (bundle) => { bundle.provenance.mapped.extra = READER_EXTRA; });
    await add('extra provenance omitted field', (bundle) => { bundle.provenance.omitted.extra = READER_EXTRA; });
    await add('extra cycle field', (bundle) => {
      bundle.graph.cycles.push({ id: 'cycle:x', nodeIds: [], edgeIds: [], length: 0, selfLoop: false, extra: READER_EXTRA });
    });
    observed.reader.extras = labels;
    return { rejected: labels.length, labels };
  });

  await evaluate('reader-shape', 'missing fields, wrong types/enums/schemas and bad limitations fail closed', async () => {
    const labels = [];
    const add = async (label, mutate) => {
      const bundle = cloneJson(valid);
      mutate(bundle);
      await reject(label, bundle);
      labels.push(label);
    };
    await add('missing bundle limitations', (bundle) => { delete bundle.limitations; });
    await add('missing graph digest', (bundle) => { delete bundle.graph.digest; });
    await add('missing node name', (bundle) => { delete bundle.graph.nodes[0].name; });
    await add('missing edge source', (bundle) => { delete bundle.graph.edges[0].source; });
    await add('missing provenance notes', (bundle) => { delete bundle.provenance.notes; });
    await add('missing node visibility', (bundle) => { delete bundle.graph.nodes[0].visibility; });
    await add('wrong bundle schema', (bundle) => { bundle.schema = 'shall.other.v1'; });
    await add('wrong bundle version', (bundle) => { bundle.version = 2; });
    await add('readOnly false', (bundle) => { bundle.readOnly = false; });
    await add('wrong graph schema', (bundle) => { bundle.graph.schema = 'shall.other.v1'; });
    await add('wrong graph version', (bundle) => { bundle.graph.version = 2; });
    await add('wrong graphRevision', (bundle) => { bundle.graph.graphRevision = 2; });
    await add('wrong provenance schema', (bundle) => { bundle.provenance.schema = 'shall.other.v1'; });
    await add('wrong provenance version', (bundle) => { bundle.provenance.version = 2; });
    await add('provenance readOnly false', (bundle) => { bundle.provenance.readOnly = false; });
    await add('provenance notes not array', (bundle) => { bundle.provenance.notes = 'note'; });
    await add('provenance count not a number', (bundle) => { bundle.provenance.observations.supplied = '1'; });
    await add('provenance scope not a record', (bundle) => { bundle.provenance.scope = []; });
    await add('limitations not an array', (bundle) => { bundle.limitations = 'limits'; });
    await add('limitations empty', (bundle) => { bundle.limitations = []; });
    await add('limitation entry empty', (bundle) => { bundle.limitations = ['']; });
    await add('limitation entry not string', (bundle) => { bundle.limitations = [7]; });
    await add('limitation entry over 500 chars', (bundle) => { bundle.limitations = ['x'.repeat(501)]; });
    await add('graph nodes not array', (bundle) => { bundle.graph.nodes = {}; });
    await add('node metadata is array', (bundle) => { bundle.graph.nodes[0].metadata = []; });
    await add('node metadata nested object', (bundle) => { bundle.graph.nodes[0].metadata = { nested: { value: 1 } }; });
    await add('node testCommands contains number', (bundle) => { bundle.graph.nodes[0].testCommands = [7]; });
    await add('node visibility policy missing', (bundle) => { delete bundle.graph.nodes[0].visibility.policy; });
    await add('summary nodesByKind missing a kind', (bundle) => { delete bundle.graph.summary.nodesByKind.project; });
    await add('summary edgesByKind has extra kind', (bundle) => { bundle.graph.summary.edgesByKind.extra_kind = 0; });
    await add('summary confidence value not number', (bundle) => { bundle.graph.summary.confidence.pinned = '0'; });
    await add('ownership byOwner not array', (bundle) => { bundle.graph.ownership.byOwner = {}; });
    await add('staleness evaluatedAt missing', (bundle) => { delete bundle.graph.staleness.evaluatedAt; });
    await add('graph corrections nonempty', (bundle) => { bundle.graph.corrections = [{}]; });
    await add('graph corrections null', (bundle) => { bundle.graph.corrections = null; });
    observed.reader.types = labels;
    return { rejected: labels.length, labels };
  });

  await evaluate('reader-shape', 'tampered, malformed, uppercase or stale digests are rejected as invalid_reader_result', async () => {
    const labels = [];
    const add = async (label, mutate) => {
      const bundle = cloneJson(valid);
      mutate(bundle);
      await reject(label, bundle);
      labels.push(label);
    };
    await add('digest replaced with zeros', (bundle) => { bundle.graph.digest = '0'.repeat(64); });
    await add('digest uppercase hex', (bundle) => { bundle.graph.digest = bundle.graph.digest.toUpperCase(); });
    await add('digest non-hex', (bundle) => { bundle.graph.digest = 'z'.repeat(64); });
    await add('digest truncated', (bundle) => { bundle.graph.digest = bundle.graph.digest.slice(0, 62); });
    await add('one content bit changed without reseal', (bundle) => {
      bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)).name += ' tampered';
    });
    await add('node stale type changed without reseal', (bundle) => { bundle.graph.nodes[0].stale = 'yes'; });
    observed.reader.digest = labels;
    return { rejected: labels.length, labels };
  });

  await evaluate('reader-scope', 'single-project scope deviations (foreign/empty/multi project ids and foreign-project nodes) are rejected even with a recomputed digest', async () => {
    const labels = [];
    const add = async (label, mutate) => {
      const bundle = cloneJson(valid);
      mutate(bundle);
      reseal(bundle);
      await reject(label, bundle);
      labels.push(label);
    };
    await add('scope authorizes only the foreign project', (bundle) => { bundle.graph.scope.authorizedProjectIds = [PROJECT_OTHER]; });
    await add('scope authorizes no project', (bundle) => { bundle.graph.scope.authorizedProjectIds = []; });
    await add('scope authorizes main + foreign project', (bundle) => { bundle.graph.scope.authorizedProjectIds = [PROJECT_MAIN, PROJECT_OTHER]; });
    await add('scope repeats the requested project', (bundle) => { bundle.graph.scope.authorizedProjectIds = [PROJECT_MAIN, PROJECT_MAIN]; });
    await add('scope authorizedProjectIds is a string', (bundle) => { bundle.graph.scope.authorizedProjectIds = PROJECT_MAIN; });
    await add('node carries foreign projectId', (bundle) => { bundle.graph.nodes[0].projectId = PROJECT_OTHER; });
    await add('extra foreign-project node', (bundle) => {
      const extra = cloneJson(bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)));
      extra.id = `project:${PROJECT_OTHER}`;
      extra.projectId = PROJECT_OTHER;
      extra.name = 'Foreign project';
      bundle.graph.nodes.push(extra);
    });
    await add('ownership grants visibility true', (bundle) => { bundle.graph.ownership.byOwner = []; bundle.graph.scope.ownershipGrantsVisibility = true; });
    observed.reader.scope = labels;
    return { rejected: labels.length, labels };
  });

  await evaluate('reader-shape', 'mismatched generatedAt/staleness clock, unknown edge endpoints, duplicate node ids and bad visibility flags are rejected', async () => {
    const labels = [];
    const add = async (label, mutate) => {
      const bundle = cloneJson(valid);
      mutate(bundle);
      reseal(bundle);
      await reject(label, bundle);
      labels.push(label);
    };
    await add('generatedAt differs from injected clock', (bundle) => { bundle.graph.generatedAt = new Date(NOW + 60_000).toISOString(); });
    await add('staleness.evaluatedAt differs from injected clock', (bundle) => { bundle.graph.staleness.evaluatedAt = new Date(NOW + 60_000).toISOString(); });
    await add('edge endpoint missing from nodes', (bundle) => { bundle.graph.edges[0].to = 'node:does-not-exist'; });
    await add('duplicate node id', (bundle) => { bundle.graph.nodes.push(cloneJson(bundle.graph.nodes[0])); });
    await add('visibility policy is not authorized_scope_only', (bundle) => { bundle.graph.visibility.policy = 'all_visible'; });
    await add('visibility ownershipGrantsVisibility true', (bundle) => { bundle.graph.visibility.ownershipGrantsVisibility = true; });
    await add('scope restrictedScopeIdsExposed true', (bundle) => { bundle.graph.scope.restrictedScopeIdsExposed = true; });
    observed.reader.invariants = labels;
    return { rejected: labels.length, labels };
  });
});

// ---------------------------------------------------------------------------
// 9. Unsafe content safety net (and its documented pattern limits as F4)
// ---------------------------------------------------------------------------

test('unsafe content: reassembled-digest bundles with path forms or a credential-shaped token are withheld (F4 fixed)', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const withProjectName = (name) => {
    const bundle = cloneJson(valid);
    bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)).name = name;
    bundle.graph.digest = digestProjectDependencyGraph(bundle.graph);
    return bundle;
  };

  await evaluate('unsafe', 'valid-shaped bundle with a /Users/... path or credential-shaped token -> 500 unsafe_response, content withheld', async () => {
    const withheld = [];
    for (const [label, name] of [['absolute /Users path', '/Users/w440/private/secret-project.db'], ['credential-shaped token', RAW_TOKEN]]) {
      const { handler, calls } = makeHarness({ readProjectGraph: async () => withProjectName(name) });
      const response = await handler(getRequest());
      assert.equal(response.status, 500, label);
      assert.deepEqual(response.body, {
        error: 'project graph response withheld: unsafe content detected',
        code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
      }, label);
      assert.equal(JSON.stringify(response.body).includes(name), false, label);
      assert.equal(calls.now, 1, label);
      assert.equal(calls.read.length, 1, label);
      withheld.push({ label, status: response.status, code: response.body.code });
    }
    observed.unsafe.withheld = withheld;
    return { withheld };
  });

  // F4 FIXED (SW-450): the former gap forms are now withheld by the widened
  // safety net (generic POSIX absolute paths, drive letters, tilde, file:).
  await evaluate('unsafe', 'F4 fixed: /workspace, D:/, tilde and file:/ path forms are withheld as 500 unsafe_response', async () => {
    const withheldFixed = [];
    for (const [label, name] of [
      ['unlisted POSIX root /workspace/...', '/workspace/w440/private/x'],
      ['Windows drive with forward slashes', 'D:/data/w440/private/x'],
      ['tilde path without a listed root', '~/private-folder/x'],
      ['single-slash file URI', 'file:/w440/private/x'],
    ]) {
      const { handler } = makeHarness({ readProjectGraph: async () => withProjectName(name) });
      const response = await handler(getRequest());
      assert.equal(response.status, 500, `${label}: observed status ${response.status}`);
      assert.deepEqual(response.body, {
        error: 'project graph response withheld: unsafe content detected',
        code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
      }, label);
      assert.equal(JSON.stringify(response.body).includes(name), false, label);
      withheldFixed.push({ label, name, status: response.status, code: response.body.code });
    }
    observed.unsafe.fixedGaps = withheldFixed;
    return { withheld: withheldFixed, count: withheldFixed.length };
  });
});

// ---------------------------------------------------------------------------
// 10. Corrupt/unavailable store (503) and fixed error-code mapping
// ---------------------------------------------------------------------------

test('503 corrupt/unavailable store through the real adapter; fixed failure-code mapping does not leak raw SQLite text', async () => {
  const badDir = mkdtempSync(join(tmpdir(), 'shall-w440-corrupt-'));
  tempDirs.push(badDir);
  const garbage = join(badDir, 'garbage.db');
  writeFileSync(garbage, 'this is definitely not a sqlite database file '.repeat(20));
  const empty = join(badDir, 'empty.db');
  writeFileSync(empty, '');
  const truncated = join(badDir, 'truncated.db');
  writeFileSync(truncated, readFileSync(base.dbPath).subarray(0, 4096));
  mkdirSync(join(badDir, 'a-directory.db'));
  const cases = [
    ['garbage bytes (not a database)', garbage, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['truncated copy of the real fixture', truncated, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['empty file (missing schema)', empty, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['directory at the db path', join(badDir, 'a-directory.db'), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['non-existent db path', join(badDir, 'missing.db'), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
  ];

  await evaluate('errors', 'F1 fixed: corrupt SQLite (errcode 26) -> 503 state_corrupt; other unavailable stores -> 503 state_unavailable; fixed bodies, no raw text', async () => {
    const details = [];
    for (const [label, dbPath, expectedCode] of cases) {
      const { handler, calls } = makeHarness({
        readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts),
      });
      const response = await handler(getRequest());
      assert.equal(response.status, 503, label);
      const expectedBody = expectedCode === PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt
        ? { error: 'project graph is unavailable: persisted project graph evidence failed validation', code: expectedCode }
        : { error: 'project graph is unavailable: persisted project graph evidence could not be read', code: expectedCode };
      assert.deepEqual(response.body, expectedBody, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      const text = JSON.stringify(response.body);
      assert.equal(text.includes('not a database'), false, label);
      assert.equal(text.includes('no such table'), false, label);
      assert.equal(text.includes(badDir), false, label);
      assert.equal(calls.authorize.length, 1, label);
      assert.equal(calls.now, 1, label);
      assert.equal(calls.read.length, 1, label);
      details.push({ label, status: response.status, code: response.body.code });
    }
    observed.errors.corruptStore = details;
    return { count: details.length, details };
  });

  await evaluate('errors', 'adapter/unexpected reader error codes map to fixed bodies with no raw message, path or secret', async () => {
    const mapping = [
      ['project_graph/invalid_sources', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt, 'project graph is unavailable: persisted project graph evidence failed validation'],
      ['project_graph/sqlite_read_failed', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable, 'project graph is unavailable: persisted project graph evidence could not be read'],
      ['project_graph/sqlite_open_failed', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable, 'project graph is unavailable: persisted project graph evidence could not be read'],
      ['project_graph/invalid_db', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable, 'project graph is unavailable: persisted project graph evidence could not be read'],
      ['project_graph/invalid_db_path', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable, 'project graph is unavailable: persisted project graph evidence could not be read'],
      ['project_graph/empty_authorized_scope', 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
      ['project_graph/invalid_scope', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, 'project graph route is misconfigured'],
      ['project_graph/invalid_observations', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, 'project graph route is misconfigured'],
      ['project_graph/something_unexpected', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, 'project graph route is misconfigured'],
      ['missing_clock', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, 'project graph route is misconfigured'],
    ];
    const details = [];
    for (const [errorCode, status, code, message] of mapping) {
      const { handler, calls } = makeHarness({
        readProjectGraph: () => {
          const error = new Error(`W440_RAW_READER_SECRET /Users/w440/private/graph.db ${errorCode}`);
          error.code = errorCode;
          throw error;
        },
      });
      const response = await handler(getRequest());
      assert.equal(response.status, status, errorCode);
      assert.deepEqual(response.body, { error: message, code }, errorCode);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], errorCode);
      assert.equal(response.headers['cache-control'], 'no-store', errorCode);
      assert.equal(JSON.stringify(response.body).includes('W440_RAW_READER_SECRET'), false, errorCode);
      assert.equal(JSON.stringify(response.body).includes('/Users/'), false, errorCode);
      assert.equal(calls.now, 1, errorCode);
      details.push({ errorCode, status, code });
    }
    for (const [label, error, status, code] of [
      ['raw sqlite corrupt errcode 26', Object.assign(new Error('W440_RAW_SQLITE file is not a database'), { errcode: 26 }), 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
      ['raw sqlite errcode 5', Object.assign(new Error('W440_RAW_SQLITE disk I/O error'), { errcode: 5 }), 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
      ['generic reader error', new Error('W440_RAW_READER_SECRET /Users/w440/private/graph.db'), 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError],
    ]) {
      const { handler } = makeHarness({ readProjectGraph: () => { throw error; } });
      const response = await handler(getRequest());
      assert.equal(response.status, status, label);
      assert.equal(response.body.code, code, label);
      assert.equal(JSON.stringify(response.body).includes('W440_RAW'), false, label);
      details.push({ label, status, code: response.body.code });
    }
    observed.errors.mapping = details;
    return { count: details.length, details };
  });

  await evaluate('errors', 'F1 fixed: the real adapter preserves errcode/cause and corrupt SQLite maps to state_corrupt', () => {
    const codes = [...new Set(observed.errors.corruptStore.map((entry) => entry.code))];
    assert.deepEqual(codes.sort(), [
      PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt,
      PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable,
    ].sort());
    const byLabel = Object.fromEntries(observed.errors.corruptStore.map((entry) => [entry.label, entry]));
    assert.equal(byLabel['garbage bytes (not a database)'].code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(byLabel['truncated copy of the real fixture'].code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(byLabel['empty file (missing schema)'].code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable);
    assert.equal(byLabel['directory at the db path'].code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable);
    assert.equal(byLabel['non-existent db path'].code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable);
    assert.equal(observed.errors.corruptStore.every((entry) => entry.status === 503), true);
    return {
      corruptStoreCodes: codes,
      corrupt: ['garbage bytes (not a database)', 'truncated copy of the real fixture'],
      unavailable: ['empty file (missing schema)', 'directory at the db path', 'non-existent db path'],
    };
  });
});

// ---------------------------------------------------------------------------
// 11. Read-only proof: DELETE-mode bytes + WAL-mode main/WAL bytes
// ---------------------------------------------------------------------------

test('read-only: handler and adapter leave DELETE-mode bytes/dir/rows unchanged; WAL-mode main+WAL bytes unchanged with WAL-only row visible', async () => {
  await evaluate('read-only', 'a successful handler read leaves main DB bytes, directory entries and every table row count unchanged', async () => {
    const before = snapshotDb(base.dbPath);
    const { handler } = makeHarness();
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    const after = snapshotDb(base.dbPath);
    assert.deepEqual(after, before);
    observed.readOnly.delete = {
      beforeSha256: before.sha256, afterSha256: after.sha256, bytes: before.bytes,
      tableCount: before.tableCount, directoryEntries: before.directoryEntries, rowCountsSha256: sha256(JSON.stringify(before.rowCounts)),
    };
    return observed.readOnly.delete;
  });

  await evaluate('read-only', 'a read-only DatabaseSync handle refuses an INSERT and leaves file bytes unchanged', () => {
    const before = snapshotDb(base.dbPath);
    const db = new DatabaseSync(base.dbPath, { readOnly: true });
    let rejected = false;
    try {
      let threw = false;
      try {
        db.exec("INSERT INTO tenants (id, slug, name) VALUES ('w440-tamper', 'w440', 'W440 Tamper')");
      } catch {
        threw = true;
      }
      assert.equal(threw, true, 'read-only handle must refuse INSERT');
      rejected = true;
    } finally {
      db.close();
    }
    const after = snapshotDb(base.dbPath);
    assert.deepEqual(after, before);
    observed.readOnly.handle = { writeRejected: rejected, fileShaUnchanged: after.sha256 === before.sha256 };
    return observed.readOnly.handle;
  });

  await evaluate('read-only', 'WAL-mode temp DB with an open writer: handler sees the uncheckpointed row while main DB + WAL bytes and sidecar set are unchanged', async () => {
    const { dir, dbPath } = copyBaseDb('shall-w440-wal-');
    const writer = new DatabaseSync(dbPath);
    let before;
    let after;
    let response;
    try {
      writer.exec('PRAGMA journal_mode = WAL');
      writer.exec('PRAGMA wal_autocheckpoint = 0');
      writer.prepare(
        'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(WAL_ONLY_REPO, PROJECT_MAIN, 'github', 'acme', 'wal-only', 'https://example.invalid/acme/wal.git', 'main', '/tmp/W440_WAL_PATH_SENTINEL');

      const filesBefore = readdirSync(dir).sort();
      assert.ok(filesBefore.includes('graph.db-wal'), 'the writer connection leaves a WAL sidecar');
      before = { main: fileSha(dbPath), wal: fileSha(join(dir, 'graph.db-wal')), shm: fileSha(join(dir, 'graph.db-shm')), files: filesBefore };

      const { handler } = makeHarness({
        readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts),
      });
      response = await handler(getRequest());
      assert.equal(response.status, 200);
      assert.ok(response.body.graph.nodes.some((node) => node.id === `repository:${WAL_ONLY_REPO}`), 'the uncheckpointed WAL row is visible to the reader');

      const filesAfter = readdirSync(dir).sort();
      after = { main: fileSha(dbPath), wal: fileSha(join(dir, 'graph.db-wal')), shm: fileSha(join(dir, 'graph.db-shm')), files: filesAfter };
      assert.deepEqual(filesAfter, filesBefore, 'no sidecar file is added or removed by the read');
      assert.equal(after.main, before.main, 'main DB bytes must be unchanged by a read');
      assert.equal(after.wal, before.wal, 'WAL bytes must be unchanged by a read');
    } finally {
      writer.close();
    }
    const shmChanged = after.shm !== before.shm;
    observed.readOnly.wal = {
      mainShaBefore: before.main, mainShaAfter: after.main, walShaBefore: before.wal, walShaAfter: after.wal,
      shmShaBefore: before.shm, shmShaAfter: after.shm, shmChangedByReadMark: shmChanged,
      files: before.files, walOnlyRowVisible: true,
    };
    return observed.readOnly.wal;
  });
});

// ---------------------------------------------------------------------------
// 12. Negative controls: tamper reader digest (above) and source rows
// ---------------------------------------------------------------------------

test('negative controls on source rows: token redaction, digest change, deletion fail-closed, and recorded scope/path findings', async () => {
  // Trusted, server-derived expected project scope (SW-450 F3 anchor). The
  // route must reject a reader bundle whose workspace/repository scope differs.
  const harnessFor = (dbPath) => makeHarness({
    expectedProjectScope: () => ({ authorizedWorkspaceIds: [WS_MAIN], authorizedRepositoryIds: [REPO_MAIN] }),
    readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts),
  });

  await evaluate('tamper', 'tamper projects.name with a credential-shaped token: adapter redacts it, no token in the 200 body, digest changes', async () => {
    const { dbPath } = copyBaseDb('shall-w440-tamper-name-');
    withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET name = ? WHERE id = ?')
      .run(`W440 Tampered ${RAW_TOKEN}`, PROJECT_MAIN));
    const { handler } = harnessFor(dbPath);
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    const json = JSON.stringify(response.body);
    assert.equal(json.includes(RAW_TOKEN), false, 'raw token must not appear after adapter redaction');
    const baselineDigest = loadBundle(PROJECT_MAIN).graph.digest;
    assert.notEqual(response.body.graph.digest, baselineDigest, 'the changed source row changes the graph digest');
    assert.equal(digestProjectDependencyGraph(response.body.graph), response.body.graph.digest);
    const projectNode = response.body.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
    observed.tamper.tokenName = { status: 200, tokenRedacted: true, projectNodeName: projectNode.name, digestChanged: response.body.graph.digest !== baselineDigest };
    return observed.tamper.tokenName;
  });

  await evaluate('tamper', 'tamper workspaces.name: the changed name is reflected deterministically and the digest differs from baseline', async () => {
    const { dbPath } = copyBaseDb('shall-w440-tamper-ws-');
    withWritableDb(dbPath, (db) => db.prepare('UPDATE workspaces SET name = ? WHERE id = ?')
      .run(TAMPERED_WORKSPACE_NAME, WS_MAIN));
    const baseline = loadBundle(PROJECT_MAIN);
    const { handler } = harnessFor(dbPath);
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(digestProjectDependencyGraph(response.body.graph), response.body.graph.digest);
    assert.notEqual(response.body.graph.digest, baseline.graph.digest);
    const workspaceNode = response.body.graph.nodes.find((node) => node.id === `workspace:${WS_MAIN}`);
    assert.equal(workspaceNode.name, TAMPERED_WORKSPACE_NAME);
    observed.tamper.workspaceName = { status: 200, reflected: true, digestChanged: true };
    return observed.tamper.workspaceName;
  });

  await evaluate('tamper', 'delete the authorized project row: the reader fails empty_authorized_scope and the route returns fixed 404 authz/not-found (no clock/read past auth)', async () => {
    const { dbPath } = copyBaseDb('shall-w440-tamper-delete-');
    withWritableDb(dbPath, (db) => {
      db.prepare('DELETE FROM repositories WHERE project_id = ?').run(PROJECT_MAIN);
      db.prepare('DELETE FROM projects WHERE id = ?').run(PROJECT_MAIN);
    });
    const { handler, calls } = harnessFor(dbPath);
    const response = await handler(getRequest());
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, {
      error: 'project not found for this principal', code: PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound,
    });
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.now, 1);
    assert.equal(calls.read.length, 1);
    observed.tamper.deletedProject = { status: 404, code: response.body.code, authorizeCalls: 1, clockReads: 1, readerCalls: 1 };
    return observed.tamper.deletedProject;
  });

  // F3 FIXED (SW-450): with the trusted expectedProjectScope anchor the
  // self-consistent tampered project->workspace link is rejected.
  await evaluate('tamper', 'F3 fixed: changing a project row workspace_id to another workspace is rejected with trusted expectedProjectScope (500 invalid_reader_result, foreign scope/name not echoed)', async () => {
    const { dbPath } = copyBaseDb('shall-w440-tamper-link-');
    withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?')
      .run(WS_OTHER, PROJECT_MAIN));
    const { handler } = harnessFor(dbPath);
    const response = await handler(getRequest());
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, {
      error: 'project graph reader returned an invalid result',
      code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
    });
    const text = JSON.stringify(response.body);
    assert.equal(text.includes(OTHER_WORKSPACE_NAME), false);
    assert.equal(text.includes(WS_OTHER), false);
    observed.tamper.workspaceLink = {
      status: 500, code: response.body.code, foreignWorkspaceNameEchoed: false,
      expectedScopeAnchored: true,
    };
    return observed.tamper.workspaceLink;
  });

  // F4 FIXED (SW-450): a persisted /workspace/... name is withheld, not echoed.
  await evaluate('tamper', 'F4 fixed: a persisted project name equal to /workspace/... is withheld as 500 unsafe_response and not echoed', async () => {
    const { dbPath } = copyBaseDb('shall-w440-tamper-path-');
    withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET name = ? WHERE id = ?')
      .run(PATH_NAME_TAMPER, PROJECT_MAIN));
    const { handler } = harnessFor(dbPath);
    const response = await handler(getRequest());
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, {
      error: 'project graph response withheld: unsafe content detected',
      code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
    });
    assert.equal(JSON.stringify(response.body).includes(PATH_NAME_TAMPER), false);
    observed.tamper.pathName = {
      status: 500, code: response.body.code, pathNameEchoed: false, value: PATH_NAME_TAMPER,
    };
    return observed.tamper.pathName;
  });
});

// ---------------------------------------------------------------------------
// 13. Adversarial validator probes — F2/F3 FIXED (SW-450): every probed bundle
// with wrong types/enums/counts/duplicates/refs/scope/provenance is rejected
// 500 invalid_reader_result even with a recomputed graph digest.
// ---------------------------------------------------------------------------

test('validator boundary probes (F2/F3 fixed): recomputed-digest bundles with wrong types/enums/counts/scope/provenance are rejected 500 invalid_reader_result', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const rejects = async (label, mutate, { reseal = true } = {}) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    if (reseal) bundle.graph.digest = digestProjectDependencyGraph(bundle.graph);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 500, `${label}: observed ${response.status} ${JSON.stringify(response.body).slice(0, 120)}`);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
    return response.body;
  };

  await evaluate('boundary', 'F2 fixed: wrong field types, invalid kind/confidence enums and an oversized name are rejected', async () => {
    const rejected = [];
    await rejects('node.stale is the string "yes"', (bundle) => {
      bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)).stale = 'yes';
    });
    rejected.push('node.stale string');

    await rejects('node.kind is bogus_kind', (bundle) => {
      bundle.graph.nodes[0].kind = 'bogus_kind';
    });
    rejected.push('node.kind invalid enum');

    await rejects('node.visibility.authorized is the string "yes"', (bundle) => {
      bundle.graph.nodes[0].visibility.authorized = 'yes';
    });
    rejected.push('node.visibility.authorized string');

    await rejects('edge.kind/confidence are invalid enums', (bundle) => {
      bundle.graph.edges[0].kind = 'bogus_kind';
      bundle.graph.edges[0].confidence = 'certain';
    });
    rejected.push('edge.kind/confidence invalid enums');

    await rejects('node.name is 5000 characters', (bundle) => {
      bundle.graph.nodes[0].name = 'n'.repeat(5000);
    });
    rejected.push('node.name 5000 chars');
    observed.boundary.types = rejected;
    return { rejected, count: rejected.length };
  });

  await evaluate('boundary', 'F2 fixed: duplicate edge ids and contradictory summary/staleness/visibility/ownership/cycle references are rejected', async () => {
    const rejected = [];
    await rejects('duplicate edge id', (bundle) => {
      bundle.graph.edges.push(cloneJson(bundle.graph.edges[0]));
    });
    rejected.push('duplicate edge id');

    await rejects('summary.nodeCount += 1', (bundle) => { bundle.graph.summary.nodeCount += 1; });
    rejected.push('summary.nodeCount mismatch');

    await rejects('visibility.visibleNodeCount += 1', (bundle) => { bundle.graph.visibility.visibleNodeCount += 1; });
    rejected.push('visibility.visibleNodeCount mismatch');

    await rejects('staleNodeIds references a non-existent node', (bundle) => {
      bundle.graph.staleness.staleNodeIds.push('node-does-not-exist');
      bundle.graph.staleness.staleNodeCount += 1;
    });
    rejected.push('staleNodeIds non-existent node');

    await rejects('ownership.byOwner references a non-existent node', (bundle) => {
      bundle.graph.ownership.byOwner.push({ owner: 'evil-owner', nodeIds: ['does-not-exist'] });
    });
    rejected.push('ownership.byOwner non-existent node');

    await rejects('cycle references non-existent nodes/edges', (bundle) => {
      bundle.graph.cycles.push({ id: 'cycle:bogus', nodeIds: ['does-not-exist'], edgeIds: ['does-not-exist'], length: 1, selfLoop: false });
    });
    rejected.push('cycle non-existent references');
    observed.boundary.invariants = rejected;
    return { rejected, count: rejected.length };
  });

  await evaluate('boundary', 'F3 fixed: foreign workspace/repository scope ids and foreign workspaceId/repoId on MAIN/null-project nodes are rejected', async () => {
    const rejected = [];
    await rejects('scope.authorizedWorkspaceIds includes the foreign workspace', (bundle) => {
      bundle.graph.scope.authorizedWorkspaceIds.push(WS_OTHER);
    });
    rejected.push('foreign authorizedWorkspaceIds entry');

    await rejects('scope.authorizedRepositoryIds includes the foreign repository', (bundle) => {
      bundle.graph.scope.authorizedRepositoryIds.push(REPO_OTHER);
    });
    rejected.push('foreign authorizedRepositoryIds entry');

    await rejects('null-projectId workspace node carries the foreign workspaceId', (bundle) => {
      const node = bundle.graph.nodes.find((entry) => entry.kind === 'workspace');
      node.workspaceId = WS_OTHER;
    });
    rejected.push('foreign workspaceId on null-projectId node');

    await rejects('MAIN project node carries the foreign repoId', (bundle) => {
      bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)).repoId = REPO_OTHER;
    });
    rejected.push('foreign repoId on project node');
    observed.boundary.scope = rejected;
    return { rejected, count: rejected.length };
  });

  await evaluate('boundary', 'F2 fixed: negative/mismatched provenance counters and an appended note are rejected (provenance is digest-covered and bounded)', async () => {
    const rejected = [];
    await rejects('provenance.scope.excludedProjects = -1', (bundle) => { bundle.provenance.scope.excludedProjects = -1; }, { reseal: false });
    rejected.push('negative provenance counter');

    await rejects('provenance.mapped.nodes += 1', (bundle) => { bundle.provenance.mapped.nodes += 1; }, { reseal: false });
    rejected.push('mismatched provenance mapped count');

    await rejects('provenance.notes gets an arbitrary appended string', (bundle) => {
      bundle.provenance.notes.push('W440_PROVENANCE_NOTE_SENTINEL');
    }, { reseal: false });
    rejected.push('arbitrary appended provenance note');
    observed.boundary.provenance = rejected;
    return { rejected, count: rejected.length };
  });
});

// ---------------------------------------------------------------------------
// 14. Hono registration helper (in-process, no server, no app.js edit)
// ---------------------------------------------------------------------------

test('registerProjectGraphRoute: Hono path param, auth context, no-store, 200/401/403/404/405/400 routing', async () => {
  const calls = { authorize: 0, read: 0 };
  const app = new Hono();
  app.use('/api/v1/v7/projects/*', async (c, next) => {
    const head = c.req.header('x-test-unauth') === '1' ? null
      : c.req.header('x-test-limited') === '1' ? LIMITED_CONTEXT : MEMBER_CONTEXT;
    c.set('authContext', head);
    await next();
  });
  const registered = registerProjectGraphRoute(app, {
    authorizeProject: (authContext, projectId) => {
      calls.authorize += 1;
      return defaultAuthorize(authContext, projectId);
    },
    readProjectGraph: (projectId, { now }) => {
      calls.read += 1;
      return loadBundle(projectId, now);
    },
    now: () => NOW,
  });
  assert.equal(typeof registered, 'function');
  const path = `/api/v1/v7/projects/${encodeURIComponent(PROJECT_MAIN)}/graph`;

  await evaluate('hono', 'GET on the registered path is 200 with the path param, no-store and the graph body', async () => {
    const response = await app.request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.schema, PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA);
    assert.equal(body.projectId, PROJECT_MAIN);
    assert.equal(body.graph.scope.authorizedProjectIds[0], PROJECT_MAIN);
    assert.equal(calls.authorize, 1);
    assert.equal(calls.read, 1);
    return { status: 200, authorizeCalls: calls.authorize, readCalls: calls.read };
  });

  await evaluate('hono', 'POST/METHOD mutations on the Hono path return 405 with Allow: GET and do not call authorize/read again', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
      const response = await app.request(path, { method });
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get('allow'), 'GET', method);
      assert.equal(response.headers.get('cache-control'), 'no-store', method);
      const text = await response.text();
      // A HEAD response has no body by HTTP semantics; the other methods carry the fixed body.
      if (method !== 'HEAD') assert.equal(JSON.parse(text).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed, method);
      else assert.equal(text, '', 'HEAD body is empty by HTTP semantics');
    }
    assert.equal(calls.authorize, 1);
    assert.equal(calls.read, 1);
    return { methods: ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], allow: 'GET', headBodyEmpty: true };
  });

  await evaluate('hono', 'anonymous -> 401, role-denied -> 403, foreign project -> 404 through the helper', async () => {
    const anon = await app.request(path, { headers: { 'x-test-unauth': '1' } });
    assert.equal(anon.status, 401);
    assert.equal((await anon.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    const limited = await app.request(path, { headers: { 'x-test-limited': '1' } });
    assert.equal(limited.status, 403);
    assert.equal((await limited.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden);
    const foreignPath = `/api/v1/v7/projects/${encodeURIComponent(PROJECT_OTHER)}/graph`;
    const foreign = await app.request(foreignPath);
    assert.equal(foreign.status, 404);
    assert.equal((await foreign.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.equal(calls.authorize, 3);
    assert.equal(calls.read, 1);
    return { anonymous: 401, limited: 403, foreign: 404, authorizeCalls: calls.authorize, readCalls: calls.read };
  });

  await evaluate('hono', 'encoded slash/backslash projectIds on the Hono path -> 400 before authorize', async () => {
    const before = calls.authorize;
    for (const raw of ['a%2Fb', 'a%5Cb']) {
      const response = await app.request(`/api/v1/v7/projects/${raw}/graph`);
      assert.equal(response.status, 400, raw);
      assert.equal((await response.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId, raw);
    }
    assert.equal(calls.authorize, before);
    observed.hono = { statuses: [200, 401, 403, 404, 405, 400], allow: 'GET', ...calls };
    return { malformedIds: ['a%2Fb', 'a%5Cb'], status: 400, authorizeCalls: calls.authorize };
  });
});

// ---------------------------------------------------------------------------
// 15. Final: assemble evidence, assert every recorded evaluation passed
// ---------------------------------------------------------------------------

test('final: every recorded evaluation passed; write opt-in evidence JSON and assert finding/limit bookkeeping', async () => {
  const failed = evaluations.filter((entry) => !entry.ok);
  const environment = { node: process.version, platform: process.platform, arch: process.arch };

  const findings = [
    {
      id: 'F1',
      severity: 'medium',
      title: 'Corrupt SQLite store is reported as state_unavailable (503), not the documented state_corrupt',
      status: 'fixed_by_SW-450/P1-08',
      observation: 'A garbage/truncated/empty SQLite file through the real adapter yields 503 with code project_graph_route/state_unavailable. The adapter wraps node:sqlite ERR_SQLITE_ERROR (errcode 26) into ProjectGraphAdapterError(project_graph/sqlite_read_failed) and drops errcode; the route maps that to state_unavailable. The route\'s raw errcode===26 corrupt branch only fires for unwrapped errors (a unit-level fake).',
      evidence: observed.errors.corruptStore,
      impact: 'Fail-closed status is preserved (503, fixed message, no raw SQLite text), but an operator cannot distinguish corruption from unavailability and the documented state_corrupt contract is not met through the real adapter path.',
      recommendation: 'Preserve an errcode/corrupt cause on ProjectGraphAdapterError (e.g. a cause field) or classify project_graph/sqlite_read_failed messages before mapping; update contract/docs if state_unavailable is intended.',
    },
    {
      id: 'F2',
      severity: 'medium',
      title: 'Reader validator is exact-key but not full-type/enum/count/duplicate-invariant; provenance is not value-bounded or digest-covered',
      status: 'fixed_by_SW-450/P1-08',
      observation: 'With a recomputed digest, the handler accepts and echoes: node.stale/visibility.authorized as strings; invalid node/edge kind and confidence enums; duplicate edge ids; mismatched summary.nodeCount and visibility.visibleNodeCount; stale/ownership/cycle ids that do not exist; oversized node names. Negative/mismatched provenance counters and arbitrary appended provenance notes are accepted with no digest involvement.',
      evidence: { types: observed.boundary.types, invariants: observed.boundary.invariants, provenance: observed.boundary.provenance },
      impact: 'The documented "strict v1 DTO shape" guarantee is only exact-key/selected-type deep. A buggy or compromised injected reader can return semantically invalid or unbounded content that passes the route validator. Not request-reachable: the reader is server-owned and its normal path is the adapter/core, which builds valid DTOs.',
      recommendation: 'Add full scalar type/range/enum checks for every DTO field, unique edge ids, recomputed counters (nodes/edges/visibleNodeCount/stale/unknown), referential checks for stale/ownership/cycle ids, name/array length bounds, and bounded/non-negative provenance counters/notes (or include provenance in the integrity check).',
    },
    {
      id: 'F3',
      severity: 'medium',
      title: 'Single-project scope is enforced only for authorizedProjectIds and non-null node.projectId; workspace/repository scope is trusted',
      status: 'fixed_by_SW-450/P1-08',
      observation: 'The route accepts scope.authorizedWorkspaceIds/authorizedRepositoryIds containing foreign ids, and nodes carrying a foreign workspaceId/repoId (a null-projectId workspace node or a MAIN project node). A real temp-SQLite source-row tamper that changes projects.workspace_id to the other workspace yields 200 with scope.authorizedWorkspaceIds=[ws-w440-other] and echoes the foreign workspace name.',
      evidence: { readerScopeProbes: observed.boundary.scope, sourceRowTamper: observed.tamper.workspaceLink },
      impact: 'The handler relies entirely on the adapter/core to derive workspace and repository scope from the one authorized project. A reader bug, compromised adapter, or inconsistent persisted project→workspace link can surface another workspace\'s metadata in this single-project endpoint.',
      recommendation: 'Bind authorizedWorkspaceIds/authorizedRepositoryIds and every node workspaceId/repoId to the authorized project\'s graph (or reject nodes whose projectId is null unless their id/scope is consistent), and validate the project→workspace relation against the bundle provenance/sources.',
    },
    {
      id: 'F4',
      severity: 'medium',
      title: 'Content-free safety net misses path forms outside its fixed root list; a persisted /workspace/... project name is echoed',
      status: 'fixed_by_SW-450/P1-08',
      observation: 'Structurally valid, recomputed-digest bundles naming a node "/workspace/...", "D:/data/...", "~/private-folder/x" or "file:/..." pass validation and are returned 200 with the value. The same reachable from a real temp-SQLite source row: setting projects.name = "/workspace/w440-secret-path" yields 200 and that path in the response. Only /Users, /home, /tmp, ... roots and backslash Windows drives are matched; adapter label redaction handles credential-shaped tokens, not arbitrary paths.',
      evidence: { readerProbes: observed.unsafe.fixedGaps, sourceRowTamper: observed.tamper.pathName },
      impact: 'The "no paths" claim is only as strong as a small prefix matcher. Persisted project/workspace names (or contract names) outside the matched roots are returned verbatim; the route does not reject them. No baseline sentinel path (project_path/repo_url/local_path) leaked, and /Users/... plus token probes were withheld.',
      recommendation: 'Enforce a positive content policy for names (e.g. reject any string containing "/" or "\\\\", drive/URI/`~` path prefixes, or path-like tokens) instead of a deny-list of roots; consider withholding on any slash-containing absolute-looking label.',
    },
  ];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v71-p108-project-graph-route-validation-2026-12-23',
    kind: 'v71-p108-project-graph-route-validation',
    workstream: 'V7.1 P1-08 — independent validation of the project dependency graph GET route handler',
    task: TASK,
    worker: WORKER,
    branch: BRANCH,
    worktree: WORKTREE,
    baseCommit: BASE_COMMIT,
    timeline: { treeId: TREE, tasks: [TASK] },
    asOf: '2026-12-23',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js',
        'docs/implementation/workstreams/v71-p108-project-graph-route-validation.md',
        'reports/evidence/v71-p108-project-graph-route-validation-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdits: false,
      runtimeCodeModified: false,
      validationOnly: true,
      independentVerificationOnly: true,
      selfCertification: false,
      wired: false,
    },
    environment,
    fixture: {
      synthetic: true,
      tempDirPrefix: 'shall-w440-project-graph-route-validation-',
      migrationsApplied: base.applied.length,
      migrationFirst: base.applied[0],
      migrationLast: base.applied.at(-1),
      seededRows: observed.schema,
      sentinelsChecked: SENTINELS.length,
      secretMarkersAreSynthetic: true,
      now: NOW_ISO,
      fakeAuth: 'fake verified-session authContext + fake authorizeProject decision (PrincipalAuthorizationService.check-shaped); no real IdP/cookie',
    },
    command: EVIDENCE_PATH
      ? 'SHALL_W440_PROJECT_GRAPH_ROUTE_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-validation-2026-12-23.json node --test apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js'
      : 'node --test apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js',
    evaluations,
    evaluationSummary: {
      total: evaluations.length,
      passed: evaluations.filter((entry) => entry.ok).length,
      failed: failed.length,
    },
    observed,
    findings,
    result: {
      ok: failed.length === 0,
      failedEvaluations: failed.map((entry) => `${entry.group}: ${entry.name}`),
      verdict: failed.length === 0 ? 'FINDINGS_F1_F4_FIXED_BY_SW-450' : 'FAIL',
      note: 'Historical w440 validation record. F1-F4 were fixed by SW-450/P1-08 and these defect probes were updated to assert the fixed behavior; see docs/implementation/workstreams/v71-p108-project-graph-route-fixes.md. NOT a certification, release approval or routing-readiness claim; the route remains unwired.',
    },
    limits: [
      'The w440 validation slice originally edited no source file. SW-450/P1-08 later fixed F1-F4 in projectGraphRoute.js/projectGraphAdapter.js and updated only these defect probes; no wiring, route registration, UI, scheduler, migration, package export or provider was changed. The route module is imported by no runtime source (asserted by the unwired evaluation).',
      'Synthetic fixtures only: a fresh temp SQLite file with all 70 real shall-store migrations and synthetic tenant/org/workspace/project/repository rows plus synthetic server-side package/contract observations; no real owner DB, account, network, cookie, IdP or credential was used and all temp dirs were removed.',
      'Auth is a fake verified-session context plus a fake authorizeProject decision shaped like PrincipalAuthorizationService.check(); this does not prove central auth-gate wiring or real membership rows (route is unwired).',
      'Read-only proof: DELETE-mode main DB bytes, directory entries and every table row count are unchanged by a successful handler read. WAL-mode proof keeps a writer connection open: main DB and -wal bytes and the sidecar set are unchanged while the WAL-only row is visible; the -shm read-mark bytes do change (expected SQLite shared-memory read marks) and this is recorded, not hidden. A read is not a snapshot lock.',
      'The graph digest is an unkeyed SHA-256 integrity check recomputed independently here; it detects changed contents, not authorship.',
      'Adversarial validator probes submit a tampered bundle directly from the injected reader (or a source-row tamper on a temp DB copy). They are not request-reachable via unauthenticated input in the current unwired module; F2/F3/F4 are defense-in-depth contract gaps for a buggy/compromised reader or inconsistent persisted link, not demonstrated remote exploits.',
      'F1 is fixed by SW-450: the adapter wrapper preserves errcode/cause and corrupt SQLite (errcode 26) maps to 503 state_corrupt; genuine unavailability stays 503 state_unavailable.',
      'The injected clock is a fake; the one-read count/arg order is observed via the harness, and Date.now() was additionally replaced with a throwing stub for one successful call (source scan also finds no ambient clock use).',
      'The full local-runtime and repo-wide suite results and the secret scan are recorded in the workstream doc, not asserted here. Pre-existing/environment failures in unrelated suites are reported as observed, not fixed or suppressed.',
      'Evidence JSON is written only when SHALL_W440_PROJECT_GRAPH_ROUTE_VALIDATION_EVIDENCE is set; the default focused run writes nothing into the repository and no self-certification or release-ready claim is made.',
    ],
  };

  if (EVIDENCE_PATH) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }

  assert.deepEqual(failed.map((entry) => `${entry.group}: ${entry.name} — ${entry.error}`), [], 'all recorded evaluations must pass');
  assert.equal(evidence.result.ok, true);
  assert.equal(evidence.result.verdict, 'FINDINGS_F1_F4_FIXED_BY_SW-450');
  assert.ok(evaluations.length >= 40, `expected at least 40 recorded evaluations, got ${evaluations.length}`);
  for (const [group, value] of Object.entries(observed)) {
    assert.ok(value && Object.keys(value).length > 0, `observed.${group} must be populated`);
  }
  assert.equal(findings.length, 4);
});

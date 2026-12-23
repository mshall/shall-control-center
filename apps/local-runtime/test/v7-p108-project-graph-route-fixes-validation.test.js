// V7.1 P1-08 / SW-460/P1-08/R05 — INDEPENDENT validation of the SW-450 fixes
// for the w440 project graph route findings F1-F4.
//
// VALIDATION ONLY. This file is NEW; no source/runtime/test/doc is edited.
// The subject is the current projectGraphRoute.js + projectGraphAdapter.js on
// branch swarm/v71-p108-project-graph-route-fixes-validation (base 64a4b69a).
//
// This is an independent harness (fresh w460 fixture, its own auth/reader
// fixtures and assertions) written from the documented contract and the
// w440 finding record, not from the w450 regression test.
//
// Fresh temp SQLite files use all 67 real shall-store migrations. Synthetic
// tenant/org/2-workspace/2-project/2-repository rows and synthetic server-side
// package/contract observations only; no owner database, real account, IdP,
// cookie, network, live server or real credential is used. Temp dirs are
// deleted in after().
//
// Covered:
//   F1 corrupt/truncated SQLite -> 503 state_corrupt; empty/missing/directory/
//      empty-schema -> 503 state_unavailable; typed errcode/cause; no raw text
//   F2 re-sealed tampered digest/types/counts/duplicates/cycles/provenance ->
//      500 invalid_reader_result; provenanceDigest is required by exact key set
//   F3 structural foreign scope rejection, optional trusted
//      expectedProjectScope anchor (mismatch -> fixed 500, no foreign name
//      echo), documented unanchored source-row-tamper limitation; anchor order
//   F4 /workspace, D:/, D:\, ~/, ~\, file:/, file://, scheme://, UNC and
//      credential-shaped tokens -> 500 unsafe_response, value withheld
//   valid handler: 200, auth -> expectedScope -> clock -> read order, 401
//      before 405, 405 Allow: GET, 400, 403/404, read-only/no writes
//   negative controls, including a fully re-derived valid self-loop cycle
//      bundle (must stay 200) and a re-sealed provenance-note control (the
//      documented unkeyed-digest limit)
//
// Residual observation R1 (Low, reported in evidence/doc): the widened safety
// net still accepts single-segment well-known POSIX root names ("/workspace",
// "/Users", "/tmp", "/etc", "/") as a node name, although the route source
// comment says the known-root branch catches short single-segment forms.
//
// Evidence output is opt-in and is never written by a default focused run:
//   SHALL_W460_PROJECT_GRAPH_ROUTE_FIXES_VALIDATION_EVIDENCE=<path> \
//     node --test apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js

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
import { digestProjectDependencyGraph } from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  ProjectGraphAdapterError,
  buildProjectGraphFromSqlite,
  digestProjectGraphProvenance,
  projectGraphProjectNodeId,
} from '../src/projectGraphAdapter.js';
import {
  PROJECT_GRAPH_ROUTE_ERROR_CODES,
  PROJECT_GRAPH_ROUTE_METHOD,
  PROJECT_GRAPH_ROUTE_PATH,
  PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA,
  createProjectGraphRouteHandler,
  registerProjectGraphRoute,
} from '../src/projectGraphRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const ROUTE_SOURCE_PATH = join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'projectGraphRoute.js');
const SRC_DIR = join(REPO_ROOT, 'apps', 'local-runtime', 'src');
const EVIDENCE_RAW = process.env.SHALL_W460_PROJECT_GRAPH_ROUTE_FIXES_VALIDATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(EVIDENCE_RAW) : null;

const TASK = 'SW-460/P1-08/R05';
const WORKER = 'w460-graph-fix-audit';
const BRANCH = 'swarm/v71-p108-project-graph-route-fixes-validation';
const WORKTREE = '.worktrees/worker-460-graph-fix-audit';
const BASE_COMMIT = '64a4b69abcaae619f93d4c7bff7e53ac2e263c94';
const FIX_COMMIT = '747d0227808630159980fc3eadf5728c276b697a';
const TREE = 'tree-5b69afa374319480';
const NEW_FILES = [
  'apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js',
  'docs/implementation/workstreams/v71-p108-project-graph-route-fixes-validation.md',
  'reports/evidence/v71-p108-project-graph-route-fixes-validation-2026-12-23.json',
];

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const TENANT = 'tenant-w460';
const ORG = 'org-w460';
const WS_MAIN = 'ws-w460-main';
const WS_OTHER = 'ws-w460-other';
const PROJECT_MAIN = 'p-w460-main';
const PROJECT_OTHER = 'p-w460-other';
const REPO_MAIN = 'repo-w460-main';
const REPO_OTHER = 'repo-w460-other';

// Credential-shaped fixture values are assembled at runtime so the repository
// secret scanner never sees a literal token.
const RAW_TOKEN = ['ghp', 'W460SyntheticTokenABCDEFGH1234567890'].join('_');
const NPM_TOKEN = ['npm', 'W460SyntheticTokenABCDEFGH1234567890'].join('_');
const XOXB_TOKEN = ['xoxb', '460000000000-W460SyntheticToken'].join('-');
const AWS_KEY = ['AKIA', 'W460ABCDEFGHIJKL'].join('');
const STRIPE_KEY = ['sk_live', 'W460SyntheticStripeKey1234'].join('_');

const OTHER_WORKSPACE_NAME = 'W460 FOREIGN WORKSPACE SENTINEL';
const PROJECT_MAIN_NAME = 'W460 Main API';
const TAMPERED_PATH_NAME = '/workspace/w460-secret-path';
const DESCRIPTION_SENTINEL = 'W460_MAIN_DESCRIPTION_SENTINEL';
const PROJECT_PATH_SENTINEL = '/tmp/W460_MAIN_REPO_PATH_SENTINEL';
const REPO_LOCAL_PATH_SENTINEL = '/tmp/W460_MAIN_REPO_LOCAL_PATH_SENTINEL';
const DOMAIN_SENTINEL = 'w460-main.invalid';
const EXTRA_SENTINEL = 'W460_REQUEST_EXTRA_SENTINEL';

const MEMBER_ACCOUNT = 'acct-w460-member';
const MEMBER_USER = 'user-w460-member';
const EXPECTED_SCOPE = Object.freeze({
  authorizedWorkspaceIds: Object.freeze([WS_MAIN]),
  authorizedRepositoryIds: Object.freeze([REPO_MAIN]),
});

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const cloneJson = (value) => JSON.parse(JSON.stringify(value));

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

const MEMBER_CONTEXT = freezeDeep({
  kind: 'session',
  principal: {
    accountId: MEMBER_ACCOUNT,
    userId: MEMBER_USER,
    tenantId: TENANT,
    status: 'active',
  },
  session: {
    id: `session-${MEMBER_ACCOUNT}`,
    accountId: MEMBER_ACCOUNT,
    revokedAt: null,
    createdAt: RECENT,
  },
});

const OBSERVATIONS = freezeDeep([
  {
    projectId: PROJECT_MAIN,
    observedAt: RECENT,
    revision: REV_B,
    previousRevision: REV_A,
    packageJson: {
      name: '@w460/main',
      version: '1.2.0',
      dependencies: { '@w460/helper': '^1.0.0' },
    },
    contracts: [{
      key: 'orders-api',
      kind: 'api_spec',
      name: 'Orders API',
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
  },
  {
    projectId: PROJECT_OTHER,
    observedAt: RECENT,
    packageJson: { name: '@w460/other', version: '0.9.0' },
    contracts: [],
    consumes: [],
  },
]);

const tempDirs = [];
let base;

function seedFixture(dbPath) {
  const writer = new DatabaseSync(dbPath);
  try {
    writer.exec('PRAGMA foreign_keys = ON');
    writer.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w460', 'W460 Tenant');
    writer.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W460 Org');
    const insertWorkspace = writer.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)');
    insertWorkspace.run(WS_MAIN, ORG, 'W460 Main Workspace');
    insertWorkspace.run(WS_OTHER, ORG, OTHER_WORKSPACE_NAME);
    const insertProject = writer.prepare(
      'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertProject.run(PROJECT_MAIN, WS_MAIN, PROJECT_MAIN_NAME, 'Main Product', DESCRIPTION_SENTINEL,
      DOMAIN_SENTINEL, 'existing', 'https://w460-user:w460-pass@example.invalid/acme/main.git',
      PROJECT_PATH_SENTINEL);
    insertProject.run(PROJECT_OTHER, WS_OTHER, 'W460 Other API', 'Other Product', 'W460_OTHER_DESCRIPTION_SENTINEL',
      'w460-other.invalid', 'existing', 'https://example.invalid/acme/other.git', '/tmp/w460-other-path');
    const insertRepo = writer.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertRepo.run(REPO_MAIN, PROJECT_MAIN, 'github', 'acme', 'main', 'https://example.invalid/acme/main.git',
      'main', REPO_LOCAL_PATH_SENTINEL);
    insertRepo.run(REPO_OTHER, PROJECT_OTHER, 'github', 'acme', 'other', 'https://example.invalid/acme/other.git',
      'main', '/tmp/w460-other-repo');
  } finally {
    writer.close();
  }
}

function createFixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w460-project-graph-route-fixes-validation-'));
  tempDirs.push(dir);
  const dbPath = join(dir, 'graph.db');
  const setup = new DatabaseSync(dbPath);
  let applied;
  try {
    setup.exec('PRAGMA journal_mode = WAL');
    applied = migrate(setup);
    // DELETE mode keeps byte/directory snapshots exact (no WAL sidecars).
    setup.exec('PRAGMA journal_mode = DELETE');
  } finally {
    setup.close();
  }
  seedFixture(dbPath);
  return { dir, dbPath, applied };
}

function copyBaseDb(prefix) {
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

function loadBundle(projectId = PROJECT_MAIN, nowIso = NOW_ISO, dbPath = base.dbPath) {
  return buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, { now: nowIso });
}

function defaultAuthorize(authContext, projectId) {
  if (projectId === PROJECT_MAIN && authContext?.principal?.accountId === MEMBER_ACCOUNT) {
    return { allowed: true, type: 'project', id: projectId, action: 'read' };
  }
  return { allowed: false, status: 404, code: 'authz/not-found', message: 'project not found for this principal' };
}

function makeHarness(overrides = {}) {
  const calls = { authorize: [], read: [], expectedScope: [], now: [], order: [] };
  const authorize = overrides.authorizeProject ?? defaultAuthorize;
  const reader = overrides.readProjectGraph ?? ((projectId, opts) => loadBundle(projectId, opts?.now));
  const clock = overrides.now ?? (() => NOW);
  const includeExpectedScope = overrides.expectedProjectScope !== null;
  const expected = overrides.expectedProjectScope ?? (() => EXPECTED_SCOPE);
  const deps = {
    authorizeProject: async (...args) => {
      calls.order.push('authorize');
      calls.authorize.push(args);
      return authorize(...args);
    },
    readProjectGraph: async (...args) => {
      calls.order.push('read');
      calls.read.push(args);
      return reader(...args);
    },
    now: (...args) => {
      calls.order.push('now');
      calls.now.push(args);
      return clock(...args);
    },
  };
  if (includeExpectedScope) {
    deps.expectedProjectScope = async (...args) => {
      calls.order.push('expectedScope');
      calls.expectedScope.push(args);
      return expected(...args);
    };
  }
  const handler = createProjectGraphRouteHandler(deps);
  return { handler, calls };
}

function getRequest(overrides = {}) {
  return { method: PROJECT_GRAPH_ROUTE_METHOD, authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN, ...overrides };
}

function findProjectNode(bundle) {
  return bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
}

function resealGraph(bundle) {
  bundle.graph.digest = digestProjectDependencyGraph(bundle.graph);
  return bundle;
}

function resealProvenance(bundle) {
  bundle.provenanceDigest = digestProjectGraphProvenance(bundle.provenance);
  return bundle;
}

function resealBoth(bundle) {
  resealProvenance(bundle);
  return resealGraph(bundle);
}

function assertFixedError(response, status, code, label) {
  assert.equal(response.status, status, label);
  assert.equal(response.body.code, code, label);
  assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  assert.equal(typeof response.body.error, 'string', label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
}

function expectInvalidReader(response, label) {
  assert.equal(response.status, 500, label);
  assert.deepEqual(response.body, {
    error: 'project graph reader returned an invalid result',
    code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
  }, label);
  assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
}

function expectUnsafe(response, label) {
  assert.equal(response.status, 500, label);
  assert.deepEqual(response.body, {
    error: 'project graph response withheld: unsafe content detected',
    code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
  }, label);
  assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
}

// ---------------------------------------------------------------------------
// Independent self-loop cycle control bundle: every derived field is re-derived
// so the validator's Kosaraju cycle recomputation (not a blanket reject) is
// exercised for a legitimate cycle.
// ---------------------------------------------------------------------------

function makeSelfLoopCycleBundle() {
  const bundle = cloneJson(loadBundle(PROJECT_MAIN));
  const projectNode = bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
  const edgeId = 'zz-w460-self-loop';
  bundle.graph.edges.push({
    id: edgeId,
    kind: 'depends_on',
    from: projectNode.id,
    to: projectNode.id,
    source: { kind: 'unknown', ref: null },
    confidence: 'unknown',
    confidenceRank: 0,
    pinnedRevision: null,
    unknowns: ['confidence_unknown', 'pinned_revision_missing', 'source_unknown', 'validation_missing'],
    lastValidatedAt: null,
    stale: true,
    staleReasons: ['never_validated', 'revision_unpinned'],
    inCycle: true,
  });
  bundle.graph.edges.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  projectNode.inCycle = true;
  bundle.graph.cycles = [{ id: 'cycle-1', nodeIds: [projectNode.id], edgeIds: [edgeId], length: 1, selfLoop: true }];
  bundle.graph.summary.edgeCount += 1;
  bundle.graph.summary.edgesByKind.depends_on += 1;
  bundle.graph.summary.confidence.unknown += 1;
  bundle.graph.summary.unknownConfidenceEdgeCount += 1;
  bundle.graph.summary.unknownConfidenceEdgeIds = [edgeId];
  bundle.graph.summary.cycleCount = 1;
  bundle.graph.summary.cyclicNodeCount = 1;
  bundle.graph.staleness.staleEdgeIds = bundle.graph.edges.filter((edge) => edge.stale).map((edge) => edge.id);
  bundle.graph.staleness.staleEdgeCount = bundle.graph.staleness.staleEdgeIds.length;
  bundle.graph.summary.staleEdgeCount = bundle.graph.staleness.staleEdgeCount;
  bundle.provenance.mapped.edges += 1;
  bundle.provenance.mapped.packageDependencyEdges += 1;
  return resealBoth(bundle);
}

// ---------------------------------------------------------------------------
// Evaluation bookkeeping (evidence is written only when the env path is set)
// ---------------------------------------------------------------------------

const evaluations = [];
const observed = {
  schema: {}, valid: {}, gates: {}, f1: {}, f2Digest: {}, f2Types: {}, f2Invariants: {},
  f2Provenance: {}, f3Structural: {}, f3Anchor: {}, f4: {}, controls: {}, residual: {}, hono: {},
};

async function evaluate(group, name, fn) {
  try {
    const detail = await fn();
    evaluations.push({ group, name, ok: true, detail: detail ?? null });
    return detail;
  } catch (error) {
    evaluations.push({
      group, name, ok: false, error: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`,
    });
    return undefined;
  }
}

function walkJsFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walkJsFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.js')) found.push(path);
  }
  return found;
}

before(() => {
  base = createFixtureDb();
});

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Fixture and static boundaries
// ---------------------------------------------------------------------------

test('fixture: 67 real migrations, synthetic seeded rows, route still unwired and imports only graph core + adapter', async () => {
  await evaluate('schema', 'fresh temp SQLite applies all 67 real migrations with the w460 synthetic seed rows', async () => {
    assert.equal(base.applied.length, 67);
    assert.equal(base.applied[0], '0001_init');
    assert.equal(base.applied.at(-1), '0067_v66_schedules');
    const db = new DatabaseSync(base.dbPath, { readOnly: true });
    try {
      const counts = {};
      for (const table of ['tenants', 'organizations', 'workspaces', 'projects', 'repositories']) {
        counts[table] = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
      }
      assert.deepEqual(counts, { tenants: 1, organizations: 1, workspaces: 2, projects: 2, repositories: 2 });
      const graphTables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%graph%' OR name LIKE '%dependency%')",
      ).all().map((row) => row.name);
      const tableCount = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'").get().c;
      observed.schema = {
        migrations: 67, first: base.applied[0], last: base.applied.at(-1), seededRows: counts, tableCount,
        projectGraphTables: graphTables,
      };
      return { migrations: 67, counts, tableCount, projectGraphTables: graphTables };
    } finally {
      db.close();
    }
  });

  await evaluate('schema', 'no runtime source imports projectGraphRoute.js; app.js/index.js do not mention it (route remains unwired)', async () => {
    const sourceFiles = walkJsFiles(SRC_DIR);
    const importers = [];
    for (const file of sourceFiles) {
      if (file === ROUTE_SOURCE_PATH) continue;
      const text = readFileSync(file, 'utf8');
      if (/projectGraphRoute(?:\.js)?/.test(text)) importers.push(file);
    }
    assert.deepEqual(importers, [], 'no runtime source (other than the route module) may import projectGraphRoute.js');
    const appText = readFileSync(join(SRC_DIR, 'app.js'), 'utf8');
    const indexText = readFileSync(join(SRC_DIR, 'index.js'), 'utf8');
    assert.equal(appText.includes('projectGraphRoute'), false);
    assert.equal(indexText.includes('projectGraphRoute'), false);
    const detail = {
      runtimeSourceFilesScanned: sourceFiles.length,
      importers,
      appMentionsRoute: appText.includes('projectGraphRoute'),
      indexMentionsRoute: indexText.includes('projectGraphRoute'),
    };
    observed.schema.unwired = detail;
    return detail;
  });

  await evaluate('schema', 'route module imports only the graph core and the adapter', async () => {
    const source = readFileSync(ROUTE_SOURCE_PATH, 'utf8');
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    assert.equal(imports.length, 2);
    assert.ok(imports.some((specifier) => specifier.endsWith('packages/shall-product/src/projectDependencyGraph.js')), imports.join(','));
    assert.ok(imports.some((specifier) => specifier === './projectGraphAdapter.js'), imports.join(','));
    observed.schema.routeImports = imports;
    return { imports };
  });
});

// ---------------------------------------------------------------------------
// 2. Valid route over the real adapter / real SQLite
// ---------------------------------------------------------------------------

test('valid: real SQLite -> adapter -> handler is 200 with scope, digests, auth -> expectedScope -> clock -> read order and zero writes', async () => {
  await evaluate('valid', '200 response: exact v1 shape, single-project scope, actor from verified session, digest recomputed, provenanceDigest not echoed', async () => {
    const beforeSnapshot = snapshotDb(base.dbPath);
    const { handler, calls } = makeHarness();
    const response = await handler(getRequest());
    const afterSnapshot = snapshotDb(base.dbPath);
    assert.equal(response.status, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const body = response.body;
    assert.equal(body.schema, PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA);
    assert.equal(body.version, 1);
    assert.equal(body.readOnly, true);
    assert.deepEqual(body.route, { method: 'GET', path: PROJECT_GRAPH_ROUTE_PATH });
    assert.deepEqual(body.actor, { source: 'verified_session', userId: MEMBER_USER, accountId: MEMBER_ACCOUNT });
    assert.equal(body.projectId, PROJECT_MAIN);
    assert.deepEqual(body.adapter, { schema: 'shall.projectGraphAdapter.v1', version: 1 });
    assert.deepEqual(body.graph.scope.authorizedProjectIds, [PROJECT_MAIN]);
    assert.deepEqual(body.graph.scope.authorizedWorkspaceIds, [WS_MAIN]);
    assert.deepEqual(body.graph.scope.authorizedRepositoryIds, [REPO_MAIN]);
    assert.equal(body.graph.generatedAt, NOW_ISO);
    assert.equal(body.graph.staleness.evaluatedAt, NOW_ISO);
    assert.equal(digestProjectDependencyGraph(body.graph), body.graph.digest);
    assert.equal('provenanceDigest' in body, false, 'bundle-only provenanceDigest must not be echoed');
    assert.equal('provenanceDigest' in body.provenance, false);
    assert.deepEqual(Object.keys(body).sort(), [
      'schema', 'version', 'route', 'readOnly', 'actor', 'projectId', 'adapter', 'graph', 'provenance', 'limitations',
    ].sort());
    assert.ok(body.limitations.length >= 9);
    assert.equal(body.provenance.mapped.nodes, body.graph.nodes.length);
    assert.equal(body.provenance.mapped.edges, body.graph.edges.length);
    assert.equal(findProjectNode({ graph: body.graph }).name, PROJECT_MAIN_NAME);
    assert.ok(body.graph.nodes.some((node) => node.name === '@w460/main'), 'one-slash scoped package name stays allowed');

    // call order + argument hygiene
    assert.deepEqual(calls.order, ['authorize', 'expectedScope', 'now', 'read']);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.authorize[0].length, 2);
    assert.equal(calls.authorize[0][0], MEMBER_CONTEXT);
    assert.equal(calls.authorize[0][1], PROJECT_MAIN);
    assert.equal(calls.expectedScope.length, 1);
    assert.equal(calls.expectedScope[0].length, 2);
    assert.equal(calls.expectedScope[0][0], MEMBER_CONTEXT);
    assert.equal(calls.expectedScope[0][1], PROJECT_MAIN);
    assert.equal(calls.now.length, 1);
    assert.equal(calls.now[0].length, 0);
    assert.equal(calls.read.length, 1);
    assert.equal(calls.read[0].length, 2);
    assert.equal(calls.read[0][0], PROJECT_MAIN);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });

    // no persisted writes: bytes, directory entries, table set + row counts
    assert.deepEqual(afterSnapshot, beforeSnapshot, 'a successful handler read must not change DB bytes/rows or directory entries');

    // the read-only handle refuses a write and leaves the DB unchanged
    const ro = new DatabaseSync(base.dbPath, { readOnly: true });
    let refused = false;
    try {
      try {
        ro.exec("INSERT INTO tenants (id, slug, name) VALUES ('w460-tamper', 'w460', 'W460 Tamper')");
      } catch {
        refused = true;
      }
    } finally {
      ro.close();
    }
    assert.equal(refused, true, 'a read-only SQLite handle must refuse INSERT');
    assert.deepEqual(snapshotDb(base.dbPath), beforeSnapshot, 'the refused INSERT must not change the database');

    observed.valid = {
      status: 200,
      nodeCount: body.graph.nodes.length,
      edgeCount: body.graph.edges.length,
      digest: body.graph.digest,
      actor: body.actor,
      order: calls.order,
      readOnlySnapshotEqual: true,
      readOnlyInsertRefused: refused,
      provenanceDigestEchoed: 'provenanceDigest' in body,
    };
    return observed.valid;
  });

  await evaluate('valid', 'baseline response is content-free: persisted descriptions, paths, URLs, foreign workspace name and credential sentinels are absent', async () => {
    const response = await (makeHarness()).handler(getRequest());
    assert.equal(response.status, 200);
    const text = JSON.stringify(response.body);
    const sentinels = [
      DESCRIPTION_SENTINEL, PROJECT_PATH_SENTINEL, REPO_LOCAL_PATH_SENTINEL, DOMAIN_SENTINEL,
      OTHER_WORKSPACE_NAME, 'W460 Other API', RAW_TOKEN, NPM_TOKEN, 'example.invalid',
    ];
    for (const sentinel of sentinels) {
      assert.equal(text.includes(sentinel), false, `baseline response must not contain ${sentinel}`);
    }
    assert.equal(text.includes(WS_OTHER), false);
    assert.equal(text.includes('W460_OTHER_DESCRIPTION_SENTINEL'), false);
    observed.valid.sentinelsChecked = sentinels.length;
    observed.valid.contentFree = true;
    return { sentinelsChecked: sentinels.length, contentFree: true };
  });
});

// ---------------------------------------------------------------------------
// 3. Preserved authentication / method / id / authorization gates and order
// ---------------------------------------------------------------------------

test('gates: 401 before 405, 405 Allow: GET, 400 before authorize, 403/404 fail closed, malformed/throwing authorizer, request extras ignored', async () => {
  await evaluate('gates', '401 missing/invalid/revoked verified-session contexts fail closed before authorize', async () => {
    const cases = [
      ['missing auth', { authContext: null }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired],
      ['missing auth (undefined)', { authContext: undefined }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired],
      ['wrong kind', { authContext: { kind: 'api-token', principal: { accountId: MEMBER_ACCOUNT, userId: MEMBER_USER }, session: {} } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
      ['empty principal', { authContext: { kind: 'session', principal: {}, session: { accountId: MEMBER_ACCOUNT } } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
      ['revoked session', { authContext: { kind: 'session', principal: { accountId: MEMBER_ACCOUNT, userId: MEMBER_USER, status: 'active' }, session: { accountId: MEMBER_ACCOUNT, revokedAt: RECENT } } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
      ['session/account mismatch', { authContext: { kind: 'session', principal: { accountId: MEMBER_ACCOUNT, userId: MEMBER_USER }, session: { accountId: 'acct-w460-other' } } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ];
    for (const [label, overrides, code] of cases) {
      const { handler, calls } = makeHarness();
      const response = await handler(getRequest(overrides));
      assertFixedError(response, 401, code, label);
      assert.equal(calls.authorize.length, 0, label);
      assert.equal(calls.expectedScope.length, 0, label);
      assert.equal(calls.now.length, 0, label);
      assert.equal(calls.read.length, 0, label);
    }
    return { cases: cases.map(([label, , code]) => ({ label, code })), authorizeCalls: 0, clockReads: 0, readerCalls: 0 };
  });

  await evaluate('gates', '405 for POST/HEAD/OPTIONS/DELETE with Allow: GET and no authorize/clock/read; auth still wins over method', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'get']) {
      const { handler, calls } = makeHarness();
      const response = await handler(getRequest({ method }));
      assertFixedError(response, 405, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed, method);
      assert.equal(response.headers.allow, 'GET', method);
      assert.equal(calls.authorize.length, 0, method);
      assert.equal(calls.expectedScope.length, 0, method);
      assert.equal(calls.now.length, 0, method);
      assert.equal(calls.read.length, 0, method);
    }
    const unauthenticatedPost = await (makeHarness()).handler(getRequest({ method: 'POST', authContext: null }));
    assertFixedError(unauthenticatedPost, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, 'POST without auth');
    return { methods: ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'get'], status: 405, allow: 'GET', authBeforeMethod: true };
  });

  await evaluate('gates', '400 malformed project ids fail before authorize; a 160-char id reaches authorize and gets 404', async () => {
    for (const bad of ['../other', 'a/b', 'a\\b', '', ' x ', '.', '..', 'p'.repeat(161), 'p\u0000x']) {
      const { handler, calls } = makeHarness();
      const response = await handler(getRequest({ projectId: bad }));
      assertFixedError(response, 400, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId, JSON.stringify(bad));
      assert.equal(calls.authorize.length, 0, JSON.stringify(bad));
    }
    const { handler, calls } = makeHarness();
    const boundary = await handler(getRequest({ projectId: 'p'.repeat(160) }));
    assertFixedError(boundary, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, '160-char id');
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.expectedScope.length, 0);
    assert.equal(calls.now.length, 0);
    assert.equal(calls.read.length, 0);
    return { malformedRejected: 9, maxLength: 160, maxLengthStatus: 404 };
  });

  await evaluate('gates', '403 denial and 404 foreign project use fixed bodies; malformed or throwing authorizers fail closed without raw text', async () => {
    const denied = makeHarness({ authorizeProject: () => ({ allowed: false, status: 403, code: 'authz/forbidden' }) });
    const deniedResponse = await denied.handler(getRequest());
    assertFixedError(deniedResponse, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, '403');
    assert.equal(denied.calls.authorize.length, 1);
    assert.equal(denied.calls.expectedScope.length, 0);
    assert.equal(denied.calls.now.length, 0);
    assert.equal(denied.calls.read.length, 0);

    const foreign = makeHarness();
    const foreignResponse = await foreign.handler(getRequest({ projectId: PROJECT_OTHER }));
    assertFixedError(foreignResponse, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, '404');
    assert.equal(foreign.calls.authorize.length, 1);
    assert.equal(foreign.calls.expectedScope.length, 0);
    assert.equal(foreign.calls.now.length, 0);
    assert.equal(foreign.calls.read.length, 0);

    const malformed = makeHarness({ authorizeProject: () => null });
    const malformedResponse = await malformed.handler(getRequest());
    assertFixedError(malformedResponse, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidAuthorizationResult, 'malformed decision');
    assert.equal(malformed.calls.now.length, 0);
    assert.equal(malformed.calls.read.length, 0);

    const throwing = makeHarness({ authorizeProject: () => { throw new Error('W460_AUTHORIZER_RAW_SECRET'); } });
    const throwingResponse = await throwing.handler(getRequest());
    assertFixedError(throwingResponse, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError, 'throwing authorizer');
    assert.equal(JSON.stringify(throwingResponse.body).includes('W460_AUTHORIZER_RAW_SECRET'), false);
    assert.equal(throwing.calls.now.length, 0);
    assert.equal(throwing.calls.read.length, 0);

    return { denied: 403, notFound: 404, malformed: 500, throwing: 500, clockReads: 0, readerCalls: 0 };
  });

  await evaluate('gates', 'request query/body/headers/actor/scope/clock extras are ignored and never reach the injected deps', async () => {
    const request = {
      ...getRequest(),
      actor: { accountId: 'acct-w460-evil', userId: 'user-w460-evil', role: 'owner' },
      owner: 'W460_EXTRA_SENTINEL',
      scope: { authorizedWorkspaceIds: [WS_OTHER], authorizedRepositoryIds: [REPO_OTHER] },
      roles: ['owner'],
      body: { owner: EXTRA_SENTINEL, now: '2000-01-01T00:00:00.000Z' },
      query: { now: '2000-01-01T00:00:00.000Z', authContext: 'evil' },
      headers: { authorization: `Bearer ${EXTRA_SENTINEL}` },
      now: () => '2000-01-01T00:00:00.000Z',
    };
    const { handler, calls } = makeHarness();
    const response = await handler(request);
    assert.equal(response.status, 200);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.authorize[0].length, 2);
    assert.equal(calls.authorize[0][0], MEMBER_CONTEXT);
    assert.equal(calls.authorize[0][1], PROJECT_MAIN);
    assert.equal(calls.expectedScope.length, 1);
    assert.equal(calls.expectedScope[0].length, 2);
    assert.equal(calls.expectedScope[0][0], MEMBER_CONTEXT);
    assert.equal(calls.expectedScope[0][1], PROJECT_MAIN);
    assert.equal(calls.now.length, 1);
    assert.deepEqual(calls.now[0], []);
    assert.equal(calls.read.length, 1);
    assert.equal(calls.read[0].length, 2);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
    assert.deepEqual(response.body.actor, { source: 'verified_session', userId: MEMBER_USER, accountId: MEMBER_ACCOUNT });
    assert.equal(JSON.stringify(response.body).includes(EXTRA_SENTINEL), false);
    assert.equal(JSON.stringify(response.body).includes('acct-w460-evil'), false);
    return { status: 200, depsArgCounts: { authorize: 2, expectedScope: 2, now: 0, read: 2 }, extrasReachedDeps: false };
  });

  await evaluate('gates', 'invalid injected clock fails closed with fixed 500 before the reader', async () => {
    const { handler, calls } = makeHarness({ now: () => 'not-an-iso-instant' });
    const response = await handler(getRequest());
    assertFixedError(response, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, 'invalid clock');
    assert.equal(calls.now.length, 1);
    assert.equal(calls.read.length, 0);
    return { status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, clockReads: 1, readerCalls: 0 };
  });

  observed.gates = {
    authCases: 6,
    methodCases: 8,
    authBeforeMethod: true,
    malformedIds: 9,
    maxLengthStatus: 404,
    deniedStatus: 403,
    foreignStatus: 404,
    malformedAuthorizationStatus: 500,
    throwingAuthorizerStatus: 500,
    extrasIgnored: true,
    invalidClockStatus: 500,
  };
});

// ---------------------------------------------------------------------------
// 4. F1 — real corrupt / truncated / empty / missing SQLite
// ---------------------------------------------------------------------------

test('F1: corrupt and truncated temp SQLite -> 503 state_corrupt; empty, missing, directory and empty-schema -> 503 state_unavailable; typed errcode/cause preserved', async () => {
  const badDir = mkdtempSync(join(tmpdir(), 'shall-w460-f1-'));
  tempDirs.push(badDir);
  const garbage = join(badDir, 'garbage.db');
  writeFileSync(garbage, 'W460 definitely not a sqlite database file '.repeat(40));
  const truncated4096 = join(badDir, 'truncated-4096.db');
  writeFileSync(truncated4096, readFileSync(base.dbPath).subarray(0, 4096));
  const truncated100 = join(badDir, 'truncated-100.db');
  writeFileSync(truncated100, readFileSync(base.dbPath).subarray(0, 100));
  const zeroByte = join(badDir, 'empty.db');
  writeFileSync(zeroByte, Buffer.alloc(0));
  const oneByte = join(badDir, 'one-byte.db');
  writeFileSync(oneByte, Buffer.from('x'));
  const missingPath = join(badDir, 'missing.db');
  const directoryPath = join(badDir, 'directory.db');
  mkdirSync(directoryPath);
  const emptySchema = join(badDir, 'empty-schema.db');
  const emptySetup = new DatabaseSync(emptySchema);
  try {
    emptySetup.exec('CREATE TABLE unrelated_w460 (id INTEGER PRIMARY KEY)');
  } finally {
    emptySetup.close();
  }

  await evaluate('f1', 'real adapter via handler: garbage, truncated 4096-byte and truncated 100-byte stores -> 503 state_corrupt; fixed bodies, no raw SQLite text/paths', async () => {
    const cases = [
      ['garbage bytes (not a database)', garbage],
      ['truncated real fixture (4096 bytes)', truncated4096],
      ['truncated real fixture (100 bytes)', truncated100],
    ];
    for (const [label, dbPath] of cases) {
      const { handler, calls } = makeHarness({
        readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
          dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
        ),
      });
      const response = await handler(getRequest());
      assert.equal(response.status, 503, label);
      assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      const text = JSON.stringify(response.body);
      for (const leak of [badDir, dbPath, 'not a database', 'malformed', 'SQLITE', 'no such table']) {
        assert.equal(text.includes(leak), false, `${label} must not echo ${leak}`);
      }
      assert.equal(calls.authorize.length, 1, label);
      assert.equal(calls.expectedScope.length, 1, label);
      assert.equal(calls.now.length, 1, label);
      assert.equal(calls.read.length, 1, label);
    }
    return { cases: cases.map(([label]) => ({ label, status: 503, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt })) };
  });

  await evaluate('f1', 'real adapter via handler: zero-byte file, missing path, directory path and an empty-schema SQLite DB -> 503 state_unavailable', async () => {
    const cases = [
      ['zero-byte empty file', zeroByte],
      ['non-existent db path', missingPath],
      ['directory at the db path', directoryPath],
      ['SQLite database with no project schema', emptySchema],
    ];
    for (const [label, dbPath] of cases) {
      const { handler, calls } = makeHarness({
        readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
          dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
        ),
      });
      const response = await handler(getRequest());
      assert.equal(response.status, 503, label);
      assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      const text = JSON.stringify(response.body);
      for (const leak of [badDir, dbPath, 'not a database', 'malformed', 'SQLITE', 'no such table']) {
        assert.equal(text.includes(leak), false, `${label} must not echo ${leak}`);
      }
      assert.equal(calls.authorize.length, 1, label);
      assert.equal(calls.expectedScope.length, 1, label);
      assert.equal(calls.now.length, 1, label);
      assert.equal(calls.read.length, 1, label);
    }
    return { cases: cases.map(([label]) => ({ label, status: 503, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable })) };
  });

  await evaluate('f1', 'ProjectGraphAdapterError is typed and preserves driver errcode + cause for corrupt and missing stores', async () => {
    let unknown = null;
    try {
      loadBundle(PROJECT_MAIN, NOW_ISO, garbage);
    } catch (error) {
      unknown = error;
    }
    assert.ok(unknown instanceof ProjectGraphAdapterError, 'must be a ProjectGraphAdapterError');
    assert.equal(unknown.name, 'ProjectGraphAdapterError');
    assert.equal(unknown.code, 'project_graph/sqlite_read_failed');
    assert.equal(unknown.errcode, 26);
    assert.ok(unknown.cause instanceof Error);
    assert.equal(unknown.cause.errcode, 26);
    assert.match(String(unknown.message), /not a database/i);

    let missing = null;
    try {
      loadBundle(PROJECT_MAIN, NOW_ISO, missingPath);
    } catch (error) {
      missing = error;
    }
    assert.ok(missing instanceof ProjectGraphAdapterError);
    assert.equal(missing.code, 'project_graph/sqlite_open_failed');
    assert.equal(missing.errcode, 14);
    assert.ok(missing.cause instanceof Error);
    assert.equal(missing.cause.errcode, 14);

    observed.f1.typedErrors = {
      corrupt: { code: unknown.code, errcode: unknown.errcode, causeErrcode: unknown.cause.errcode },
      missing: { code: missing.code, errcode: missing.errcode, causeErrcode: missing.cause.errcode },
    };
    return observed.f1.typedErrors;
  });

  await evaluate('f1', 'route error mapping walks the typed cause chain: errcode 26/11 or corruption text -> state_corrupt; other typed SQLite failures -> state_unavailable', async () => {
    const typed = [
      ['wrapped errcode 26', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W460 raw text', { errcode: 26 }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
      ['wrapped errcode 11', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W460 raw text', { errcode: 11 }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
      ['cause errcode 26', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W460 raw text', { cause: Object.assign(new Error('W460 cause'), { errcode: 26 }) }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
      ['corrupt driver text', new ProjectGraphAdapterError('project_graph/sqlite_open_failed', 'W460 file is not a database'), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
      ['wrapped errcode 5', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W460 raw text', { errcode: 5 }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
      ['plain typed read failure', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W460 raw text'), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ];
    for (const [label, error, expectedCode] of typed) {
      const { handler } = makeHarness({ readProjectGraph: () => { throw error; } });
      const response = await handler(getRequest());
      assert.equal(response.status, 503, label);
      assert.equal(response.body.code, expectedCode, label);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
      assert.equal(response.headers['cache-control'], 'no-store', label);
      assert.equal(JSON.stringify(response.body).includes('W460 raw text'), false, label);
      assert.equal(JSON.stringify(response.body).includes('W460 cause'), false, label);
    }
    return { cases: typed.map(([label, , code]) => ({ label, code })) };
  });

  await evaluate('f1', 'documented edge nuance: a 1-byte effectively-empty file is 503 state_unavailable via SQLite errcode 1 (no schema)', async () => {
    const { handler } = makeHarness({
      readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
        oneByte, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
      ),
    });
    const response = await handler(getRequest());
    assert.equal(response.status, 503);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable);
    observed.f1.edgeNuance = { '1-byte file': { status: 503, code: response.body.code } };
    observed.f1.classification = {
      corrupt: ['garbage bytes', 'truncated 4096 bytes', 'truncated 100 bytes'],
      unavailable: ['zero-byte empty file', 'missing path', 'directory path', 'empty-schema SQLite', '1-byte effectively-empty file'],
    };
    return observed.f1.edgeNuance;
  });
});

// ---------------------------------------------------------------------------
// 5. F2 — digest gates, provenanceDigest required
// ---------------------------------------------------------------------------

test('F2 digest: tampered graph digest/content, missing or malformed provenanceDigest and provenance changes all -> 500 invalid_reader_result', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  assert.equal(valid.provenanceDigest, digestProjectGraphProvenance(valid.provenance));

  await evaluate('f2-digest', 'adapter bundle carries a 64-hex provenanceDigest equal to the recomputed digest (response may not echo it)', async () => {
    assert.match(valid.provenanceDigest, /^[0-9a-f]{64}$/);
    assert.equal(valid.provenanceDigest, digestProjectGraphProvenance(valid.provenance));
    assert.equal('provenanceDigest' in valid.graph, false);
    observed.f2Digest.provenanceDigest = valid.provenanceDigest;
    return { provenanceDigest: valid.provenanceDigest };
  });

  await evaluate('f2-digest', 'altered digest / content without re-seal / missing-uppercase-short-wrong provenanceDigest / extra keys -> fixed 500 invalid_reader_result', async () => {
    const reject = async (label, mutate) => {
      const bundle = cloneJson(valid);
      mutate(bundle);
      const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
      const response = await handler(getRequest());
      expectInvalidReader(response, label);
      assert.equal(calls.now.length, 1, label);
      assert.equal(calls.read.length, 1, label);
      assert.equal(JSON.stringify(response.body).includes('W460'), false, label);
    };
    await reject('graph digest replaced with zeros', (bundle) => { bundle.graph.digest = '0'.repeat(64); });
    await reject('node name changed without re-sealing the graph digest', (bundle) => {
      findProjectNode(bundle).name = 'W460 Renamed API';
    });
    await reject('provenanceDigest missing', (bundle) => { delete bundle.provenanceDigest; });
    await reject('provenanceDigest uppercase hex', (bundle) => { bundle.provenanceDigest = bundle.provenanceDigest.toUpperCase(); });
    await reject('provenanceDigest truncated to 63 chars', (bundle) => { bundle.provenanceDigest = bundle.provenanceDigest.slice(0, 63); });
    await reject('provenanceDigest is a wrong valid-shaped digest', (bundle) => { bundle.provenanceDigest = '0'.repeat(64); });
    await reject('provenance note appended without re-sealing provenanceDigest', (bundle) => {
      bundle.provenance.notes.push('W460_UNSEALED_PROVENANCE_NOTE');
    });
    await reject('provenance.mapped.nodes +1 without re-sealing provenanceDigest', (bundle) => {
      bundle.provenance.mapped.nodes += 1;
    });
    await reject('extra bundle key', (bundle) => { bundle.extra = 'W460_EXTRA_BUNDLE_SENTINEL'; });
    await reject('extra graph key', (bundle) => { bundle.graph.extra = 'W460_EXTRA_GRAPH_SENTINEL'; });
    await reject('extra provenance key', (bundle) => { bundle.provenance.extra = 'W460_EXTRA_PROVENANCE_SENTINEL'; });
    await reject('extra node key', (bundle) => { bundle.graph.nodes[0].extra = true; });
    return {
      rejected: 12,
      bodyKeys: ['code', 'error'],
      status: 500,
      code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
    };
  });

  await evaluate('f2-digest', 'control: a safe node-name rename with recomputed graph digest is accepted 200 (rejections are not a blanket reject)', async () => {
    const bundle = cloneJson(valid);
    findProjectNode(bundle).name = 'W460 Renamed API';
    resealGraph(bundle);
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(findProjectNode({ graph: response.body.graph }).name, 'W460 Renamed API');
    return { status: 200, name: 'W460 Renamed API' };
  });
});

// ---------------------------------------------------------------------------
// 6. F2 — types / enums / bounds after re-sealing the unkeyed graph digest
// ---------------------------------------------------------------------------

test('F2 types: re-sealed tampered scalar types, enums, shapes and bounds -> 500 invalid_reader_result', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    expectInvalidReader(await handler(getRequest()), label);
  };
  const projectNode = (bundle) => bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
  const someNode = (bundle) => bundle.graph.nodes[0];

  await evaluate('f2-types', 'node scalar types / name bounds / metadata / sorted arrays after graph digest re-seal -> 500 invalid_reader_result', async () => {
    const cases = [
      ['node.stale is a string', (bundle) => { someNode(bundle).stale = 'yes'; }],
      ['node.inCycle is a string', (bundle) => { someNode(bundle).inCycle = 'no'; }],
      ['node.visibility.authorized is a string', (bundle) => { someNode(bundle).visibility.authorized = 'yes'; }],
      ['node.visibility.policy is not authorized_scope_only', (bundle) => { someNode(bundle).visibility.policy = 'all_visible'; }],
      ['node.visibility has an extra key', (bundle) => { someNode(bundle).visibility.extra = true; }],
      ['node.kind is an invalid enum', (bundle) => { someNode(bundle).kind = 'bogus_kind'; }],
      ['node.name is 513 characters', (bundle) => { someNode(bundle).name = 'n'.repeat(513); }],
      ['node.owner is an empty string', (bundle) => { someNode(bundle).owner = ''; }],
      ['node.repoId is a number', (bundle) => { someNode(bundle).repoId = 7; }],
      ['node.path is an object', (bundle) => { someNode(bundle).path = {}; }],
      ['node.lastValidatedAt is not a canonical ISO instant', (bundle) => { someNode(bundle).lastValidatedAt = 'not-a-date'; }],
      ['node.lastValidatedAt is date-only', (bundle) => { someNode(bundle).lastValidatedAt = '2026-12-23'; }],
      ['node.testCommands contains a number', (bundle) => { someNode(bundle).testCommands = [7]; }],
      ['node.unknowns is not sorted', (bundle) => { someNode(bundle).unknowns = ['b', 'a']; }],
      ['node.testCommands is not sorted', (bundle) => { someNode(bundle).testCommands = ['b', 'a']; }],
      ['node.metadata has a nested object value', (bundle) => { someNode(bundle).metadata = { nested: { x: 1 } }; }],
      ['node.metadata has an array value', (bundle) => { someNode(bundle).metadata = { arr: [1] }; }],
      ['node.metadata has 65 keys', (bundle) => {
        someNode(bundle).metadata = Object.fromEntries(Array.from({ length: 65 }, (_unused, index) => [`k${index}`, 'v']));
      }],
      ['node.metadata has a 513-char string value', (bundle) => { someNode(bundle).metadata = { long: 'v'.repeat(513) }; }],
      ['project node metadata name type changed', (bundle) => { projectNode(bundle).path = { file: 'x' }; }],
    ];
    for (const [label, mutate] of cases) await reject(label, mutate);
    observed.f2Types.nodeProbes = cases.map(([label]) => label);
    return { cases: cases.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });

  await evaluate('f2-types', 'edge enums/rank/source/pinned/unknown/stale types and graph policy flags after graph digest re-seal -> 500 invalid_reader_result', async () => {
    const cases = [
      ['edge.kind is an invalid enum', (bundle) => { bundle.graph.edges[0].kind = 'bogus_kind'; }],
      ['edge.confidence is an invalid enum', (bundle) => { bundle.graph.edges[0].confidence = 'certain'; }],
      ['edge.confidenceRank disagrees with confidence', (bundle) => { bundle.graph.edges[0].confidenceRank = 99; }],
      ['edge.source.kind is not a string', (bundle) => { bundle.graph.edges[0].source.kind = 7; }],
      ['edge.pinnedRevision is a number', (bundle) => { bundle.graph.edges[0].pinnedRevision = 7; }],
      ['edge.staleReasons is a string', (bundle) => { bundle.graph.edges[0].staleReasons = 'never_validated'; }],
      ['edge.stale is a string', (bundle) => { bundle.graph.edges[0].stale = 'no'; }],
      ['edge.unknowns is not sorted', (bundle) => { bundle.graph.edges[0].unknowns = ['b', 'a']; }],
      ['edge.lastValidatedAt is not a canonical ISO instant', (bundle) => { bundle.graph.edges[0].lastValidatedAt = '2026-12-23'; }],
      ['visibility.ownershipGrantsVisibility is true', (bundle) => { bundle.graph.visibility.ownershipGrantsVisibility = true; }],
      ['visibility.restrictedScopePrecedence is false', (bundle) => { bundle.graph.visibility.restrictedScopePrecedence = false; }],
      ['visibility.visibleNodeCount is not an integer', (bundle) => { bundle.graph.visibility.visibleNodeCount = 7.5; }],
      ['ownership.policy is not metadata_only_separate_from_visibility', (bundle) => { bundle.graph.ownership.policy = 'visible_owner'; }],
      ['policy.staleAfterDays is negative', (bundle) => { bundle.graph.policy.staleAfterDays = -1; }],
      ['graph.graphRevision is not 1', (bundle) => { bundle.graph.graphRevision = 2; }],
      ['graph.corrections is non-empty', (bundle) => { bundle.graph.corrections = [{}]; }],
      ['graph.scope.restrictedScopeIdsExposed is true', (bundle) => { bundle.graph.scope.restrictedScopeIdsExposed = true; }],
      ['graph.scope.ownershipGrantsVisibility is true', (bundle) => { bundle.graph.scope.ownershipGrantsVisibility = true; }],
      ['summary.nodesByKind is not a count', (bundle) => { bundle.graph.summary.nodesByKind.project = 'x'; }],
      ['provenance.readOnly is false', (before) => { before.provenance.readOnly = false; }],
    ];
    for (const [label, mutate] of cases) await reject(label, mutate);
    observed.f2Types.edgeAndPolicyProbes = cases.map(([label]) => label);
    return { cases: cases.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });
});

// ---------------------------------------------------------------------------
// 7. F2 — counts, duplicates, references, derived flags, cycles
// ---------------------------------------------------------------------------

test('F2 invariants: re-sealed tampered counts, duplicate ids, dangling references, derived flags and cycles -> 500 invalid_reader_result', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    expectInvalidReader(await handler(getRequest()), label);
  };
  const someNode = (bundle) => bundle.graph.nodes[0];
  const dependsOn = (bundle) => bundle.graph.edges.find((edge) => edge.kind === 'depends_on');

  await evaluate('f2-invariants', 'duplicate node/edge ids, contradicted summary/visibility/staleness counts and dangling stale/ownership/edge refs -> 500 invalid_reader_result', async () => {
    const cases = [
      ['duplicate node id', (bundle) => {
        bundle.graph.nodes.push(cloneJson(bundle.graph.nodes[0]));
        bundle.graph.nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }],
      ['duplicate edge id', (bundle) => {
        bundle.graph.edges.push(cloneJson(bundle.graph.edges[0]));
        bundle.graph.edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }],
      ['summary.nodeCount disagrees with nodes.length', (bundle) => { bundle.graph.summary.nodeCount += 1; }],
      ['summary.edgeCount disagrees with edges.length', (bundle) => { bundle.graph.summary.edgeCount += 1; }],
      ['summary.nodesByKind.project inflated', (bundle) => { bundle.graph.summary.nodesByKind.project += 1; }],
      ['summary.edgesByKind.depends_on inflated', (bundle) => { bundle.graph.summary.edgesByKind.depends_on += 1; }],
      ['summary.confidence.declared inflated', (bundle) => { bundle.graph.summary.confidence.declared += 1; }],
      ['summary.unknownConfidenceEdgeCount wrong', (bundle) => { bundle.graph.summary.unknownConfidenceEdgeCount += 1; }],
      ['summary.ownedNodeCount inflated', (bundle) => { bundle.graph.summary.ownedNodeCount += 1; }],
      ['summary.unownedNodeCount wrong', (bundle) => { bundle.graph.summary.unownedNodeCount += 1; }],
      ['summary.staleEdgeCount wrong', (bundle) => { bundle.graph.summary.staleEdgeCount += 1; }],
      ['summary.staleNodeCount wrong', (bundle) => { bundle.graph.summary.staleNodeCount += 1; }],
      ['summary.cycleCount wrong', (bundle) => { bundle.graph.summary.cycleCount = 1; }],
      ['summary.cyclicNodeCount wrong', (bundle) => { bundle.graph.summary.cyclicNodeCount = 1; }],
      ['visibility.visibleNodeCount disagrees with nodes.length', (bundle) => { bundle.graph.visibility.visibleNodeCount += 1; }],
      ['staleness.staleNodeIds has a dangling id', (bundle) => {
        bundle.graph.staleness.staleNodeIds.push('node-does-not-exist');
        bundle.graph.staleness.staleNodeCount += 1;
      }],
      ['staleness.staleEdgeIds has a dangling id', (bundle) => {
        bundle.graph.staleness.staleEdgeIds.push('edge-does-not-exist');
        bundle.graph.staleness.staleEdgeCount += 1;
      }],
      ['staleness.staleAfterDays disagrees with policy', (bundle) => { bundle.graph.staleness.staleAfterDays += 1; }],
      ['ownership.byOwner entries do not match node owners', (bundle) => {
        bundle.graph.ownership.byOwner = [{ owner: 'W460 Owner', nodeIds: [bundle.graph.nodes[0].id] }];
      }],
      ['ownership.unownedNodeIds misses nodes', (bundle) => { bundle.graph.ownership.unownedNodeIds.pop(); }],
      ['ownership.unownedNodeIds is not sorted', (bundle) => { bundle.graph.ownership.unownedNodeIds.reverse(); }],
      ['edge.from references an unknown node', (bundle) => { bundle.graph.edges[0].from = 'node-does-not-exist'; }],
      ['edge.to references an unknown node', (bundle) => { bundle.graph.edges[0].to = 'node-does-not-exist'; }],
      ['edge lost its required derived unknown token', (bundle) => { dependsOn(bundle).unknowns = []; }],
      ['node.stale is true without staleReasons', (bundle) => { someNode(bundle).stale = true; }],
      ['node.inCycle is true without a computed cycle', (bundle) => { someNode(bundle).inCycle = true; }],
      ['edge.stale disagrees with staleReasons', (bundle) => { bundle.graph.edges[0].stale = !bundle.graph.edges[0].stale; }],
      ['node.staleReasons disagrees with lastValidatedAt/clock', (bundle) => {
        someNode(bundle).lastValidatedAt = null;
      }],
    ];
    for (const [label, mutate] of cases) await reject(label, mutate);
    observed.f2Invariants.cases = cases.map(([label]) => label);
    return { cases: cases.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });

  await evaluate('f2-invariants', 'tampered cycles list / cyclic ids with re-sealed digest -> 500 invalid_reader_result', async () => {
    const nodeId = someNode(valid).id;
    const cycles = [
      ['fabricated cycle with a nonexistent node', (bundle) => {
        bundle.graph.cycles = [{ id: 'cycle-1', nodeIds: ['node-does-not-exist'], edgeIds: [], length: 1, selfLoop: false }];
      }],
      ['fabricated cycle with valid node but no cycle edges', (bundle) => {
        bundle.graph.cycles = [{ id: 'cycle-1', nodeIds: [nodeId], edgeIds: [], length: 1, selfLoop: true }];
      }],
      ['cycle id is not cycle-1', (bundle) => {
        bundle.graph.cycles = [{ id: 'cycle-9', nodeIds: [nodeId], edgeIds: [], length: 1, selfLoop: false }];
      }],
    ];
    for (const [label, mutate] of cycles) await reject(label, mutate);
    observed.f2Invariants.cycleCases = cycles.map(([label]) => label);
    return { cases: cycles.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });

  await evaluate('f2-invariants', 'control: a fully re-derived valid self-loop cycle bundle is accepted 200', async () => {
    const bundle = makeSelfLoopCycleBundle();
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(response.body.graph.cycles.length, 1);
    assert.equal(response.body.graph.cycles[0].selfLoop, true);
    assert.equal(response.body.graph.summary.cycleCount, 1);
    assert.equal(response.body.graph.nodes.find((node) => node.id === bundle.graph.cycles[0].nodeIds[0]).inCycle, true);
    observed.controls.validSelfLoopCycle = {
      status: 200,
      cycleCount: response.body.graph.summary.cycleCount,
      cyclicNodeCount: response.body.graph.summary.cyclicNodeCount,
      selfLoop: response.body.graph.cycles[0].selfLoop,
    };
    return observed.controls.validSelfLoopCycle;
  });
});

// ---------------------------------------------------------------------------
// 8. F2 — provenance bounds and digest coverage
// ---------------------------------------------------------------------------

test('F2 provenance: re-sealed negative/mismatched counters, oversized notes, invalid types and digest-required -> 500 invalid_reader_result', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealBoth(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    expectInvalidReader(await handler(getRequest()), label);
  };

  await evaluate('f2-provenance', 're-sealed provenance counter bounds / graph consistency / notes -> 500 invalid_reader_result even after provenanceDigest recomputation', async () => {
    const cases = [
      ['negative scope.excludedProjects', (bundle) => { bundle.provenance.scope.excludedProjects = -1; }],
      ['negative omitted.contracts', (bundle) => { bundle.provenance.omitted.contracts = -1; }],
      ['mapped.nodes disagrees with graph.nodes.length', (bundle) => { bundle.provenance.mapped.nodes += 1; }],
      ['mapped.projects disagrees with project nodes', (bundle) => { bundle.provenance.mapped.projects += 1; }],
      ['provenance.scope.projects disagrees with project nodes', (bundle) => { bundle.provenance.scope.projects += 1; }],
      ['provenance.scope.workspaces disagrees with workspace nodes', (bundle) => { bundle.provenance.scope.workspaces += 1; }],
      ['provenance.scope.repositories disagrees with repository nodes', (bundle) => { bundle.provenance.scope.repositories += 1; }],
      ['mapped.manifestNodes disagrees with manifest nodes', (bundle) => { bundle.provenance.mapped.manifestNodes += 1; }],
      ['mapped.contractNodes disagrees with contract nodes', (bundle) => { bundle.provenance.mapped.contractNodes += 1; }],
      ['mapped.packageNodes exceeds shared_package nodes', (bundle) => { bundle.provenance.mapped.packageNodes = 99; }],
      ['mapped.packageDependencyEdges disagrees with depends_on edges', (bundle) => { bundle.provenance.mapped.packageDependencyEdges += 1; }],
      ['mapped.contractConsumptionEdges disagrees with contract edges', (bundle) => { bundle.provenance.mapped.contractConsumptionEdges += 1; }],
      ['observations.supplied != authorized + excluded', (bundle) => { bundle.provenance.observations.supplied += 1; }],
      ['observations.authorized exceeds projects', (bundle) => { bundle.provenance.observations.authorized += 10; }],
      ['observations.manifest counts do not sum to authorized', (bundle) => { bundle.provenance.observations.missingManifest += 1; }],
      ['projectsWithoutObservation disagrees with projects - authorized', (bundle) => {
        bundle.provenance.observations.projectsWithoutObservation += 1;
      }],
      ['a provenance note exceeds the 500-char bound', (bundle) => { bundle.provenance.notes.push('x'.repeat(501)); }],
      ['provenance has 65 notes', (bundle) => {
        bundle.provenance.notes = Array.from({ length: 65 }, () => 'W460 note');
      }],
      ['provenance note is empty', (bundle) => { bundle.provenance.notes.push(''); }],
      ['provenance counter is not a safe integer', (bundle) => {
        bundle.provenance.scope.projects = Number.MAX_SAFE_INTEGER + 1;
      }],
      ['provenance.observations.supplied is negative', (bundle) => { bundle.provenance.observations.supplied = -1; }],
      ['provenance.notes is not an array', (bundle) => { bundle.provenance.notes = 'W460 note'; }],
    ];
    for (const [label, mutate] of cases) await reject(label, mutate);
    observed.f2Provenance.cases = cases.map(([label]) => label);
    return { cases: cases.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });

  await evaluate('f2-provenance', 'control/limit: appending a bounded provenance note AFTER recomputing both unkeyed digests is accepted 200 (documented unkeyed-digest limit)', async () => {
    const bundle = cloneJson(valid);
    bundle.provenance.notes.push('W460 RESEALED PROVENANCE NOTE');
    resealBoth(bundle);
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    assert.equal(response.status, 200);
    assert.ok(response.body.provenance.notes.includes('W460 RESEALED PROVENANCE NOTE'));
    observed.controls.resealedProvenanceNoteAccepted = true;
    return { status: 200, resealedProvenanceNoteAccepted: true };
  });
});

// ---------------------------------------------------------------------------
// 9. F3 — structural single-project scope binding
// ---------------------------------------------------------------------------

test('F3 structural: foreign workspace/repository scope and node scope ids are rejected even without the optional anchor', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle);
    // No expectedProjectScope: this isolates the structural checks.
    const { handler, calls } = makeHarness({
      expectedProjectScope: null,
      readProjectGraph: async () => bundle,
    });
    const response = await handler(getRequest());
    expectInvalidReader(response, label);
    assert.equal(calls.expectedScope.length, 0, label);
    assert.equal(calls.now.length, 1, label);
    assert.equal(calls.read.length, 1, label);
  };
  const someNonWorkspace = (bundle) => bundle.graph.nodes.find((node) => node.kind !== 'workspace');

  await evaluate('f3-structural', 'foreign scope arrays, node workspaceId/repoId, workspace/project null rules -> 500 invalid_reader_result with no anchor', async () => {
    const cases = [
      ['scope.authorizedWorkspaceIds is the foreign workspace', (bundle) => {
        bundle.graph.scope.authorizedWorkspaceIds = [WS_OTHER];
      }],
      ['scope.authorizedWorkspaceIds adds the foreign workspace', (bundle) => {
        bundle.graph.scope.authorizedWorkspaceIds.push(WS_OTHER);
      }],
      ['scope.authorizedWorkspaceIds is empty', (bundle) => {
        bundle.graph.scope.authorizedWorkspaceIds = [];
      }],
      ['scope.authorizedRepositoryIds adds the foreign repository', (bundle) => {
        bundle.graph.scope.authorizedRepositoryIds.push(REPO_OTHER);
      }],
      ['scope.authorizedRepositoryIds is the foreign repository only', (bundle) => {
        bundle.graph.scope.authorizedRepositoryIds = [REPO_OTHER];
      }],
      ['scope.authorizedRepositoryIds is duplicated', (bundle) => {
        bundle.graph.scope.authorizedRepositoryIds = [REPO_MAIN, REPO_MAIN];
      }],
      ['scope.authorizedProjectIds differs from the requested project', (bundle) => {
        bundle.graph.scope.authorizedProjectIds = [PROJECT_OTHER];
      }],
      ['project node carries the foreign workspaceId', (bundle) => {
        findProjectNode(bundle).workspaceId = WS_OTHER;
      }],
      ['project node carries the foreign repoId', (bundle) => {
        findProjectNode(bundle).repoId = REPO_OTHER;
      }],
      ['contract node carries the foreign workspaceId', (bundle) => {
        someNonWorkspace(bundle).workspaceId = WS_OTHER;
      }],
      ['contract node carries the foreign repoId', (bundle) => {
        someNonWorkspace(bundle).repoId = REPO_OTHER;
      }],
      ['workspace node carries the foreign workspaceId', (bundle) => {
        bundle.graph.nodes.find((node) => node.kind === 'workspace').workspaceId = WS_OTHER;
      }],
      ['repository node carries the foreign repoId', (bundle) => {
        bundle.graph.nodes.find((node) => node.kind === 'repository').repoId = REPO_OTHER;
      }],
      ['repository node has a null repoId', (bundle) => {
        bundle.graph.nodes.find((node) => node.kind === 'repository').repoId = null;
      }],
      ['workspace node carries a non-null projectId', (bundle) => {
        bundle.graph.nodes.find((node) => node.kind === 'workspace').projectId = PROJECT_MAIN;
      }],
      ['a non-workspace node has a null projectId', (bundle) => {
        someNonWorkspace(bundle).projectId = null;
      }],
      ['a second project node is added', (bundle) => {
        const extra = cloneJson(findProjectNode(bundle));
        extra.id = 'project:p-w460-second';
        bundle.graph.nodes.push(extra);
        bundle.graph.nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }],
      ['a second workspace node is added', (bundle) => {
        const extra = cloneJson(bundle.graph.nodes.find((node) => node.kind === 'workspace'));
        extra.id = 'workspace:ws-w460-second';
        bundle.graph.nodes.push(extra);
        bundle.graph.nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }],
      ['a repository node is missing for an authorized repository', (bundle) => {
        bundle.graph.nodes = bundle.graph.nodes.filter((node) => node.kind !== 'repository');
      }],
    ];
    for (const [label, mutate] of cases) await reject(label, mutate);
    observed.f3Structural.cases = cases.map(([label]) => label);
    return { cases: cases.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });
});

// ---------------------------------------------------------------------------
// 10. F3 — trusted expectedProjectScope anchor + documented unanchored limit
// ---------------------------------------------------------------------------

test('F3 anchor: source-row workspace tamper -> 500 invalid_reader_result with no foreign name echo; without resolver still 200 (documented limit); malformed anchor fails closed', async () => {
  const { dbPath } = copyBaseDb('shall-w460-link-tamper-');
  withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?')
    .run(WS_OTHER, PROJECT_MAIN));
  const tampered = buildProjectGraphFromSqlite(
    dbPath, { authorizedProjectIds: [PROJECT_MAIN] }, OBSERVATIONS, { now: NOW_ISO },
  );

  await evaluate('f3-anchor', 'source-row projects.workspace_id tamper yields a structurally self-consistent foreign bundle (tamper control)', async () => {
    assert.deepEqual(tampered.graph.scope.authorizedWorkspaceIds, [WS_OTHER]);
    assert.equal(tampered.graph.nodes.filter((node) => node.kind === 'workspace').length, 1);
    assert.equal(JSON.stringify(tampered).includes(OTHER_WORKSPACE_NAME), true);
    return {
      authorizedWorkspaceIds: tampered.graph.scope.authorizedWorkspaceIds,
      foreignWorkspaceNamePresentInTamperedBundle: true,
    };
  });

  await evaluate('f3-anchor', 'with trusted expectedProjectScope anchor: tampered link -> 500 invalid_reader_result, no foreign workspace name/id echoed, read happened once', async () => {
    const { handler, calls } = makeHarness({
      readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
        dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
      ),
    });
    const response = await handler(getRequest());
    expectInvalidReader(response, 'anchor mismatch on source-row tamper');
    const text = JSON.stringify(response.body);
    assert.equal(text.includes(OTHER_WORKSPACE_NAME), false);
    assert.equal(text.includes(WS_OTHER), false);
    assert.equal(text.includes('W460 Main Workspace'), false);
    assert.deepEqual(calls.order, ['authorize', 'expectedScope', 'now', 'read']);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.expectedScope.length, 1);
    assert.equal(calls.now.length, 1);
    assert.equal(calls.read.length, 1);
    return { status: 500, code: response.body.code, foreignNameEchoed: false, order: calls.order };
  });

  await evaluate('f3-anchor', 'documented limit: the SAME source-row tamper without an expectedProjectScope resolver is accepted 200 and echoes the foreign workspace (resolver required for F3 protection)', async () => {
    const { handler, calls } = makeHarness({
      expectedProjectScope: null,
      readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
        dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
      ),
    });
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.graph.scope.authorizedWorkspaceIds, [WS_OTHER]);
    assert.equal(JSON.stringify(response.body).includes(OTHER_WORKSPACE_NAME), true);
    assert.equal(calls.expectedScope.length, 0);
    observed.f3Anchor.unanchoredSourceRowTamper = {
      status: 200,
      authorizedWorkspaceIds: response.body.graph.scope.authorizedWorkspaceIds,
      foreignWorkspaceNameEchoed: true,
      resolverSupplied: false,
      documentedLimit: true,
    };
    return observed.f3Anchor.unanchoredSourceRowTamper;
  });

  await evaluate('f3-anchor', 'supplied anchor mismatch on an otherwise valid bundle (repository/workspace) -> 500 fixed body, no foreign id echoed', async () => {
    const valid = loadBundle(PROJECT_MAIN);
    const cases = [
      ['anchor repository list differs', { authorizedWorkspaceIds: [WS_MAIN], authorizedRepositoryIds: [REPO_OTHER] }],
      ['anchor workspace list differs', { authorizedWorkspaceIds: [WS_OTHER], authorizedRepositoryIds: [REPO_MAIN] }],
      ['anchor allows extra repository', { authorizedWorkspaceIds: [WS_MAIN], authorizedRepositoryIds: [REPO_MAIN, REPO_OTHER] }],
    ];
    for (const [label, scope] of cases) {
      const { handler, calls } = makeHarness({ expectedProjectScope: () => scope });
      const response = await handler(getRequest());
      expectInvalidReader(response, label);
      const text = JSON.stringify(response.body);
      assert.equal(text.includes(REPO_OTHER), false, label);
      assert.equal(text.includes(WS_OTHER), false, label);
      assert.equal(calls.read.length, 1, label);
    }
    return { cases: cases.map(([label]) => label), status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult };
  });

  await evaluate('f3-anchor', 'malformed expectedProjectScope results fail closed 500 invalid_configuration before clock/read', async () => {
    const cases = [
      ['null', null],
      ['missing repository list', { authorizedWorkspaceIds: [WS_MAIN] }],
      ['extra key', { authorizedWorkspaceIds: [WS_MAIN], authorizedRepositoryIds: [REPO_MAIN], extra: true }],
      ['empty workspace list', { authorizedWorkspaceIds: [], authorizedRepositoryIds: [] }],
      ['two workspaces', { authorizedWorkspaceIds: [WS_MAIN, WS_OTHER], authorizedRepositoryIds: [REPO_MAIN] }],
      ['non-string id', { authorizedWorkspaceIds: [7], authorizedRepositoryIds: [] }],
      ['whitespace-padded id', { authorizedWorkspaceIds: [` ${WS_MAIN}`], authorizedRepositoryIds: [REPO_MAIN] }],
      ['repository list is not an array', { authorizedWorkspaceIds: [WS_MAIN], authorizedRepositoryIds: 'nope' }],
    ];
    for (const [label, value] of cases) {
      const { handler, calls } = makeHarness({ expectedProjectScope: () => value });
      const response = await handler(getRequest());
      assertFixedError(response, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, label);
      assert.equal(calls.authorize.length, 1, label);
      assert.equal(calls.expectedScope.length, 1, label);
      assert.equal(calls.now.length, 0, label);
      assert.equal(calls.read.length, 0, label);
    }
    return { cases: cases.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, clockReads: 0, readerCalls: 0 };
  });

  await evaluate('f3-anchor', 'a throwing expectedProjectScope fails closed without raw text and before clock/read; 403 denial never invokes the anchor', async () => {
    const throwing = makeHarness({ expectedProjectScope: () => { throw new Error('W460_EXPECTED_SCOPE_RAW_SECRET'); } });
    const throwingResponse = await throwing.handler(getRequest());
    assertFixedError(throwingResponse, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError, 'throwing anchor');
    assert.equal(JSON.stringify(throwingResponse.body).includes('W460_EXPECTED_SCOPE_RAW_SECRET'), false);
    assert.equal(throwing.calls.now.length, 0);
    assert.equal(throwing.calls.read.length, 0);

    const denied = makeHarness({ authorizeProject: () => ({ allowed: false, status: 403, code: 'authz/forbidden' }) });
    const deniedResponse = await denied.handler(getRequest());
    assertFixedError(deniedResponse, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, '403 anchor skip');
    assert.equal(denied.calls.expectedScope.length, 0);
    assert.equal(denied.calls.now.length, 0);
    assert.equal(denied.calls.read.length, 0);
    return { throwingStatus: 500, throwingCode: PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError, deniedAnchorCalls: 0 };
  });
});

// ---------------------------------------------------------------------------
// 11. F4 — content safety net
// ---------------------------------------------------------------------------

test('F4: /workspace, Windows drive, tilde, file:/URI/URI, UNC paths and credential tokens -> 500 unsafe_response (withheld, not echoed)', async () => {
  const valid = loadBundle(PROJECT_MAIN);

  await evaluate('f4', 'all widened path/URI/token forms are withheld with the exact fixed 500 body and no value echo', async () => {
    const forms = [
      ['POSIX /workspace path', '/workspace/w460/private/x'],
      ['POSIX /Users path', '/Users/w460/private/secret-project.db'],
      ['POSIX /data path', '/data/w460/private/x'],
      ['POSIX /usr path', '/usr/w460/private/x'],
      ['Windows drive with forward slashes', 'D:/data/w460/private/x'],
      ['Windows drive with backslashes', 'D:\\data\\w460\\private\\x'],
      ['tilde home path with forward slash', '~/private-folder/x'],
      ['tilde home path with backslash', '~\\private-folder\\x'],
      ['file single-slash URI', 'file:/w460/private/x'],
      ['file triple-slash URI', 'file:///w460/private/x'],
      ['https URI', 'https://w460.invalid/private/x'],
      ['UNC path', '\\\\server\\share\\w460-secret'],
      ['GitHub token', RAW_TOKEN],
      ['npm token', NPM_TOKEN],
      ['Slack token', XOXB_TOKEN],
      ['AWS access key id', AWS_KEY],
      ['Stripe live key', STRIPE_KEY],
    ];
    for (const [label, value] of forms) {
      const bundle = cloneJson(valid);
      findProjectNode(bundle).name = value;
      resealGraph(bundle);
      const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
      const response = await handler(getRequest());
      expectUnsafe(response, label);
      assert.equal(JSON.stringify(response.body).includes(value), false, `${label} must not echo the value`);
      assert.equal(JSON.stringify(response.body).includes('W460'), false, `${label} body must be content-free`);
      assert.equal(calls.now.length, 1, label);
      assert.equal(calls.read.length, 1, label);
    }
    observed.f4.withheld = forms.map(([label]) => ({
      label, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
    }));
    return { cases: forms.length, status: 500, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse };
  });

  await evaluate('f4', 'persisted projects.name = /workspace/... through the real adapter -> 500 unsafe_response, path not echoed, DB unchanged', async () => {
    const { dbPath } = copyBaseDb('shall-w460-path-tamper-');
    withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET name = ? WHERE id = ?')
      .run(TAMPERED_PATH_NAME, PROJECT_MAIN));
    const beforeSnapshot = snapshotDb(dbPath);
    const { handler } = makeHarness({
      readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
        dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
      ),
    });
    const response = await handler(getRequest());
    expectUnsafe(response, 'persisted path name');
    assert.equal(JSON.stringify(response.body).includes(TAMPERED_PATH_NAME), false);
    assert.deepEqual(snapshotDb(dbPath), beforeSnapshot, 'a withheld read must not write');
    observed.f4.persistedPathName = { status: 500, code: response.body.code, valueEchoed: false, dbUnchanged: true };
    return observed.f4.persistedPathName;
  });

  await evaluate('f4', 'control: legitimate one-slash names stay 200 after re-seal (@w460/main and acme/main are not treated as absolute paths)', async () => {
    const bundle = cloneJson(valid);
    findProjectNode(bundle).name = '@w460/main';
    resealGraph(bundle);
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(findProjectNode({ graph: response.body.graph }).name, '@w460/main');
    assert.ok(response.body.graph.nodes.some((node) => node.name === 'acme/main'));
    return { status: 200, '@w460/main': true, 'acme/main': true };
  });
});

// ---------------------------------------------------------------------------
// 12. Residual observation R1 + final controls
// ---------------------------------------------------------------------------

test('residual R1: single-segment well-known POSIX root names are still echoed although the route comment says the known-root branch catches them', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const roots = ['/workspace', '/Users', '/tmp', '/etc', '/'];
  const accepted = [];
  for (const name of roots) {
    const bundle = cloneJson(valid);
    findProjectNode(bundle).name = name;
    resealGraph(bundle);
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    assert.equal(response.status, 200, `${name} is currently accepted`);
    assert.equal(findProjectNode({ graph: response.body.graph }).name, name);
    accepted.push(name);
  }
  observed.residual.singleSegmentRoots = {
    status: 200,
    accepted,
    note: 'Form with a trailing slash or any deeper segment (e.g. /workspace/x) is rejected 500 unsafe_response; the bare root name is not.',
  };
  return observed.residual.singleSegmentRoots;
});

test('controls: safe mutations after re-seal stay 200 and all recorded evaluations passed (verdict bookkeeping)', async () => {
  await evaluate('controls', 'safe re-sealed workspace name change is accepted 200 and the new name is present with a matching digest', async () => {
    const bundle = cloneJson(loadBundle(PROJECT_MAIN));
    bundle.graph.nodes.find((node) => node.kind === 'workspace').name = 'W460 Renamed Workspace';
    resealGraph(bundle);
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(response.body.graph.nodes.find((node) => node.kind === 'workspace').name, 'W460 Renamed Workspace');
    assert.equal(digestProjectDependencyGraph(response.body.graph), response.body.graph.digest);
    return { status: 200 };
  });

  await evaluate('controls', 'a non-canonical negative control: the pre-fix w440 defect bundle (stale as a string, recomputed graph digest) is now rejected 500', async () => {
    const bundle = cloneJson(loadBundle(PROJECT_MAIN));
    bundle.graph.nodes[0].stale = 'yes';
    bundle.graph.digest = digestProjectDependencyGraph(bundle.graph);
    const response = await (makeHarness({ readProjectGraph: async () => bundle })).handler(getRequest());
    expectInvalidReader(response, 'w440 F2 type defect probe');
    return { status: 500, code: response.body.code };
  });

  await evaluate('controls', 'unmodified valid bundle is accepted 200 on every control invocation (no global state leak)', async () => {
    const a = await (makeHarness()).handler(getRequest());
    const b = await (makeHarness()).handler(getRequest());
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.body.graph.digest, b.body.graph.digest);
    assert.equal(a.body.graph.digest, loadBundle(PROJECT_MAIN).graph.digest);
    return { status: 200, digestStable: true };
  });
});

// ---------------------------------------------------------------------------
// 13. Thin Hono registration still passes the optional anchor through
// ---------------------------------------------------------------------------

test('Hono helper: registered path carries the anchor, returns 200 and method 405 with Allow: GET', async () => {
  await evaluate('hono', 'registerProjectGraphRoute(app, deps with expectedProjectScope) serves 200 and 405 on the encoded project path', async () => {
    const calls = { authorize: 0, expectedScope: 0, read: 0 };
    const app = new Hono();
    app.use('/api/v1/v7/projects/*', async (c, next) => {
      c.set('authContext', MEMBER_CONTEXT);
      await next();
    });
    const registered = registerProjectGraphRoute(app, {
      authorizeProject: () => {
        calls.authorize += 1;
        return { allowed: true };
      },
      expectedProjectScope: () => {
        calls.expectedScope += 1;
        return EXPECTED_SCOPE;
      },
      readProjectGraph: (projectId, { now }) => {
        calls.read += 1;
        return loadBundle(projectId, now);
      },
      now: () => NOW,
    });
    assert.equal(typeof registered, 'function');
    const path = `/api/v1/v7/projects/${encodeURIComponent(PROJECT_MAIN)}/graph`;
    const ok = await app.request(path);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const body = await ok.json();
    assert.equal(body.projectId, PROJECT_MAIN);
    assert.equal(body.graph.scope.authorizedProjectIds[0], PROJECT_MAIN);
    const post = await app.request(path, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET');
    assert.equal((await post.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
    assert.deepEqual(calls, { authorize: 1, expectedScope: 1, read: 1 });
    observed.hono = { status: 200, methodStatus: 405, allow: 'GET', calls };
    return observed.hono;
  });
});

// ---------------------------------------------------------------------------
// 14. Final: evidence only; assert every recorded evaluation passed
// ---------------------------------------------------------------------------

test('final: every recorded evaluation passed; write opt-in evidence JSON (findings/limits/confirmations)', async () => {
  const failed = evaluations.filter((entry) => !entry.ok);
  const environment = { node: process.version, platform: process.platform, arch: process.arch };
  const findings = [
    {
      id: 'w440-F1',
      source: 'w440',
      severity: 'medium',
      status: 'FIXED_CONFIRMED_INDEPENDENTLY',
      title: 'Corrupt SQLite store classification through the real adapter',
      observation: 'At base 64a4b69a, garbage/truncated SQLite mapped to 503 state_unavailable because the adapter dropped the driver errcode. The SW-450 adapter preserves errcode/cause and the route walks the cause chain: errcode 26/11 and driver corruption text -> 503 state_corrupt; zero-byte, missing, directory, empty-schema and errcode 1 (including a 1-byte effectively-empty file) -> 503 state_unavailable. Fixed bodies only; no raw SQLite text or path is echoed.',
      evidence: { classification: observed.f1.classification, typedErrors: observed.f1.typedErrors, edgeNuance: observed.f1.edgeNuance },
      impact: 'Independent real-SQLite probes confirm the documented corrupt/unavailable split and fixed error bodies.',
    },
    {
      id: 'w440-F2',
      source: 'w440',
      severity: 'medium',
      status: 'FIXED_CONFIRMED_INDEPENDENTLY_WITH_LIMITS',
      title: 'Strict reader-bundle validation and digest-covered provenance bounds',
      observation: 'After re-sealing the unkeyed graph digest and, where relevant, provenanceDigest, independently tampered scalar types/enums/bounds, counts, duplicate ids, dangling references, derived stale/inCycle/auto-unknown flags, fabricated cycles and provenance counters/notes all return the fixed 500 invalid_reader_result. provenanceDigest is required, must be 64 lowercase hex and must match the recomputed digest. A fully re-derived valid self-loop cycle stays 200. The digests remain unkeyed: a reader that recomputes BOTH digests after a bounded mutation (e.g. appended provenance note) is accepted (documented limit).',
      evidence: {
        digestCases: 12,
        typeCases: observed.f2Types,
        invariantCases: observed.f2Invariants,
        provenanceCases: observed.f2Provenance,
        resealedProvenanceNoteAccepted: observed.controls.resealedProvenanceNoteAccepted,
      },
      impact: 'The F2 acceptance probes are closed for malformed/tampered content within the documented unkeyed-digest and fixed-bound limits; strict validation is the semantic guard.',
    },
    {
      id: 'w440-F3',
      source: 'w440',
      severity: 'medium',
      status: 'FIXED_CONFIRMED_INDEPENDENTLY_WITH_WIRING_LIMIT',
      title: 'Single-project workspace/repository scope binding and trusted expectedProjectScope anchor',
      observation: 'Structural scope binding (one workspace node, exactly one project node for the requested project, repository nodes equal scope, every node workspaceId/projectId/repoId bound) rejects foreign scope/node ids without any anchor. With an injected trusted expectedProjectScope, a real temp-SQLite projects.workspace_id tamper to the other workspace returns 500 invalid_reader_result and the fixed body contains no foreign workspace name or id. WITHOUT the resolver the same tampered row is accepted 200 and echoes the foreign workspace (documented source-row-tamper limitation). Malformed/throwing anchors fail closed before the clock/reader.',
      evidence: {
        structuralCases: observed.f3Structural.cases,
        anchoredSourceRowTamper: { resolverSupplied: true, status: 500, foreignNameEchoed: false },
        unanchoredSourceRowTamper: observed.f3Anchor.unanchoredSourceRowTamper,
      },
      impact: 'The F3 structural and anchored-reader protections are confirmed. Wiring MUST supply expectedProjectScope from a trusted server-derived allowlist; without it a self-consistent tampered project->workspace row is still accepted (w450 documented limit, asserted here). The anchor binds ids only, not label names/content.',
    },
    {
      id: 'w440-F4',
      source: 'w440',
      severity: 'medium',
      status: 'FIXED_CONFIRMED_INDEPENDENTLY_WITH_RESIDUAL_R1',
      title: 'Widened content safety net for paths/URIs/tokens',
      observation: 'Reader bundles and a persisted projects.name containing /workspace/..., /Users/..., /data/..., /usr/..., D:/, D:\\, ~/, ~\\, file:/, file://, an https URI, UNC, GitHub/npm/Slack/AWS/Stripe tokens all return the fixed 500 unsafe_response with the value absent. One-slash names @w460/main and acme/main remain 200. Residual R1: the bare single-segment well-known POSIX root names /workspace, /Users, /tmp, /etc and / are still accepted as a node name (see R1).',
      evidence: { withheld: observed.f4.withheld, persistedPathName: observed.f4.persistedPathName },
      impact: 'The original F4 path/URI/token forms are closed. One narrow single-segment root form remains (R1, Low).',
    },
    {
      id: 'W460-R1',
      source: 'w460',
      severity: 'low',
      status: 'OPEN_RESIDUAL',
      title: 'Single-segment well-known POSIX root names ("/workspace", "/Users", "/tmp", "/etc", "/") are still echoed as a node name',
      observation: 'The known-root UNSAFE_PATTERNS branch requires a trailing slash after the root name and the generic POSIX branch requires at least two segments. Route source comment (line ~949) says the known-root branch "also catches short single-segment forms" and the w450 fix doc says "including an explicit /workspace root"; both are not true for a root name with no trailing slash. Reader probes with a re-sealed graph digest return 200 with the exact bare root string echoed; "/workspace/" and "/workspace/x" are rejected 500 unsafe_response.',
      evidence: observed.residual.singleSegmentRoots,
      impact: 'A persisted project name set exactly to a root directory name (e.g. "/workspace") is returned 200 instead of being withheld. No deeper path, filename, secret or credential is exposed by this residual form.',
      recommendation: 'Require an end-of-string (or non-name) boundary after the known root alternatives, or reject any node name that begins with "/" / equals "/", and add a regression probe for the bare-root form.',
    },
  ];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v71-p108-project-graph-route-fixes-validation-2026-12-23',
    kind: 'v71-p108-project-graph-route-fixes-validation',
    workstream: 'V7.1 P1-08 — independent validation of the SW-450 project graph route fixes (w440 F1-F4)',
    task: TASK,
    worker: WORKER,
    branch: BRANCH,
    worktree: WORKTREE,
    baseCommit: BASE_COMMIT,
    fixCommit: FIX_COMMIT,
    timeline: { treeId: TREE, tasks: [TASK] },
    asOf: '2026-12-23',
    scope: {
      newFiles: NEW_FILES,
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
      tempDirPrefix: 'shall-w460-project-graph-route-fixes-validation-',
      migrationsApplied: base.applied.length,
      migrationFirst: base.applied[0],
      migrationLast: base.applied.at(-1),
      seededRows: observed.schema.seededRows ?? null,
      tableCount: observed.schema.tableCount ?? null,
      secretMarkersAreSynthetic: true,
      now: NOW_ISO,
      fakeAuth: 'fake verified-session authContext + fake authorizeProject decision (PrincipalAuthorizationService.check-shaped); no real IdP/cookie/network',
    },
    command: EVIDENCE_PATH
      ? 'SHALL_W460_PROJECT_GRAPH_ROUTE_FIXES_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-fixes-validation-2026-12-23.json node --test apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js'
      : 'node --test apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js',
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
      failedEvaluations: failed.map((entry) => `${entry.group}: ${entry.name} — ${entry.error}`),
      verdict: failed.length === 0 ? 'FIXES_CONFIRMED_WITH_RESIDUAL_LOW_R1' : 'FAIL',
      note: 'Independent validation evidence only; NOT a certification, release approval or routing-readiness claim. No source was edited; the route remains unwired and F3 production protection requires wiring a trusted expectedProjectScope resolver. All w440 F1-F4 fix probes passed; one Low residual safety-net observation R1 is recorded.',
    },
    limits: [
      'Validation only: no source/runtime/test/doc edited beyond the three NEW w460 files; branch swarm/v71-p108-project-graph-route-fixes-validation at base 64a4b69a (merge of the SW-450 fix commit 747d0227). The route module is still imported by no runtime source (asserted) and app.js/index.js do not mention it.',
      'Synthetic fixtures only: fresh temp SQLite files with all 67 real shall-store migrations and synthetic tenant/org/workspace/project/repository rows + synthetic server-side observations; no real owner DB, account, IdP, cookie, network or credential was touched. Temp dirs are removed in after().',
      'Auth is a fake verified-session context plus a fake authorizeProject decision shaped like PrincipalAuthorizationService.check(); central auth-gate wiring and real membership rows are not exercised. The Hono check is the thin registration helper only.',
      'F1 nuance: zero-byte, missing, directory and empty-schema stores are 503 state_unavailable; garbage and truncated stores (100/4096 bytes) are 503 state_corrupt via errcode 26/11. A 1-byte effectively-empty file is classified state_unavailable because node:sqlite reports errcode 1 (no such table) for it; the audit keeps the documented errcode-1 mapping rather than treating it as corrupt.',
      'F3 anchor is an optional injected dependency and is trusted: it is shape-validated and compared exactly to graph scope, but the route cannot prove its values. Without expectedProjectScope, a self-consistent projects.workspace_id tamper is accepted 200 with the foreign workspace name (asserted, matches the w450 documented limitation). Wiring must source expectedProjectScope from a trusted authorization snapshot. The anchor binds workspace/repository ids, not node names/content.',
      'Both graph.digest and provenanceDigest are unkeyed SHA-256: they detect changed content, not a reader that recomputes both. Asserted control: after recomputing both digests, a bounded provenance note append is accepted 200; the strict semantic validator is the primary guard. Not request-reachable.',
      'Validator limits are fixed generous bounds (10k nodes, 50k edges, etc.) and exact-key schemas; future adapter/core shape changes require an intentional validator update. Only the documented v1 adapter DTO shape is exercised.',
      'R1 (Low, OPEN residual): bare single-segment well-known POSIX roots /workspace, /Users, /tmp, /etc and / are still accepted as a node name and echoed 200; the same roots with a trailing slash or a deeper segment are withheld 500 unsafe_response. This contradicts the route source comment about "short single-segment forms" and the w450 doc wording "including an explicit /workspace root".',
      'Full local-runtime/repo-wide suite and secret-scan results are recorded in externalVerification (attached after the focused evidence run) and in the workstream doc; pre-existing/environment failures are reported, not fixed or suppressed. Evidence JSON is written only when SHALL_W460_PROJECT_GRAPH_ROUTE_FIXES_VALIDATION_EVIDENCE is set.',
    ],
    externalVerification: null,
  };

  assert.deepEqual(
    failed.map((entry) => `${entry.group}: ${entry.name} — ${entry.error}`),
    [],
    'all recorded evaluations must pass',
  );
  assert.equal(evidence.result.ok, true);
  assert.equal(evidence.result.verdict, 'FIXES_CONFIRMED_WITH_RESIDUAL_LOW_R1');
  assert.ok(evaluations.length >= 40, `expected at least 40 recorded evaluations, got ${evaluations.length}`);
  for (const [group, value] of Object.entries(observed)) {
    assert.ok(value && Object.keys(value).length > 0, `observed.${group} must be populated`);
  }
  assert.equal(findings.filter((entry) => entry.status === 'OPEN_RESIDUAL').length, 1);

  if (EVIDENCE_PATH) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }
});

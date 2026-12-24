// V7.1 P1-08 / SW-450 — regression + fix tests for the w440 findings F1–F4 on
// the project dependency graph GET route handler.
//
// Real temp SQLite (70 real shall-store migrations, synthetic tenant / org /
// workspace / project / repository rows), real projectGraphAdapter, real
// projectGraphRoute handler. Fake verified-session authContext and a fake
// authorizeProject decision (PrincipalAuthorizationService.check shape). No
// live server, network, owner database, real account or real credential.
//
// F1 corrupt SQLite -> 503 state_corrupt (errcode preserved on the typed
//    ProjectGraphAdapterError; generic SQLite failures stay state_unavailable)
// F2 strict adapter-bundle validator: types/enums/bounds, duplicate ids,
//    derived counts, referential ids, digest-covered provenance bounds
// F3 structural single-project scope binding + optional trusted
//    expectedProjectScope anchor for a self-consistent source-row link tamper
// F4 positive content safety net: arbitrary POSIX absolute paths, /workspace,
//    D:/, tilde, UNC, file:/ URIs and credential-shaped tokens are withheld
//
// Read-only proof: DELETE-mode DB bytes, directory entries and every table
// row count are unchanged by a successful handler read; a read-only handle
// refuses an INSERT. No writes, no app.js change.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
  createProjectGraphRouteHandler,
} from '../src/projectGraphRoute.js';

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const TENANT = 'tenant-w450';
const ORG = 'org-w450';
const WS_MAIN = 'ws-w450-main';
const WS_OTHER = 'ws-w450-other';
const PROJECT_MAIN = 'p-w450-main';
const PROJECT_OTHER = 'p-w450-other';
const REPO_MAIN = 'repo-w450-main';
const REPO_OTHER = 'repo-w450-other';

// Credential-shaped fixture token is assembled at runtime so the repository
// secret scanner never sees a literal token.
const RAW_TOKEN = ['ghp', 'W450SyntheticTokenABCDEFGH1234567890'].join('_');
const NPM_TOKEN = ['npm', 'W450SyntheticTokenABCDEFGH1234567890'].join('_');
const OTHER_WORKSPACE_NAME = 'W450 OTHER WORKSPACE SENTINEL';
const TAMPERED_PATH_NAME = '/workspace/w450-secret-path';

const MEMBER_ACCOUNT = 'acct-w450-member';
const MEMBER_USER = 'user-w450-member';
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
      name: '@w450/main',
      version: '1.2.0',
      dependencies: { '@w450/helper': '^1.0.0' },
      devDependencies: { '@w450/testing': '^1.0.0' },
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
    packageJson: { name: '@w450/other', version: '0.9.0' },
    contracts: [],
    consumes: [],
  },
]);

const tempDirs = [];
let base;

function createFixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w450-project-graph-route-fixes-'));
  tempDirs.push(dir);
  const dbPath = join(dir, 'graph.db');
  const setup = new DatabaseSync(dbPath);
  let applied;
  try {
    setup.exec('PRAGMA journal_mode = WAL');
    applied = migrate(setup);
    // DELETE mode keeps byte/dir snapshots exact (no WAL sidecars).
    setup.exec('PRAGMA journal_mode = DELETE');
  } finally {
    setup.close();
  }
  const writer = new DatabaseSync(dbPath);
  try {
    writer.exec('PRAGMA foreign_keys = ON');
    writer.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w450', 'W450 Tenant');
    writer.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W450 Org');
    const insertWorkspace = writer.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)');
    insertWorkspace.run(WS_MAIN, ORG, 'W450 Main Workspace');
    insertWorkspace.run(WS_OTHER, ORG, OTHER_WORKSPACE_NAME);
    const insertProject = writer.prepare(
      'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertProject.run(PROJECT_MAIN, WS_MAIN, 'W450 Main API', 'Main Product', 'W450_MAIN_DESCRIPTION_SENTINEL',
      'w450-main.invalid', 'existing', 'https://w450-user:w450-pass@example.invalid/acme/main.git',
      '/tmp/W450_MAIN_REPO_PATH_SENTINEL');
    insertProject.run(PROJECT_OTHER, WS_OTHER, 'W450 Other API', 'Other Product', 'W450_OTHER_DESCRIPTION_SENTINEL',
      'w450-other.invalid', 'existing', 'https://example.invalid/acme/other.git', '/tmp/w450-other-path');
    const insertRepo = writer.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertRepo.run(REPO_MAIN, PROJECT_MAIN, 'github', 'acme', 'main', 'https://example.invalid/acme/main.git',
      'main', '/tmp/W450_MAIN_REPO_LOCAL_PATH_SENTINEL');
    insertRepo.run(REPO_OTHER, PROJECT_OTHER, 'github', 'acme', 'other', 'https://example.invalid/acme/other.git',
      'main', '/tmp/w450-other-repo');
  } finally {
    writer.close();
  }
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
  const calls = { authorize: [], read: [], now: [], expectedScope: [], order: [] };
  const authorize = overrides.authorizeProject ?? defaultAuthorize;
  const reader = overrides.readProjectGraph ?? ((projectId, opts) => loadBundle(projectId, opts?.now));
  const clock = overrides.now ?? (() => NOW);
  const hasExpectedScope = overrides.expectedProjectScope !== null;
  const expectedScope = overrides.expectedProjectScope ?? (() => EXPECTED_SCOPE);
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
  if (hasExpectedScope) {
    deps.expectedProjectScope = async (...args) => {
      calls.order.push('expectedScope');
      calls.expectedScope.push(args);
      return expectedScope(...args);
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

function expectInvalidReader(response, label) {
  assert.equal(response.status, 500, label);
  assert.deepEqual(response.body, {
    error: 'project graph reader returned an invalid result',
    code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult,
  }, label);
  assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
}

before(() => {
  base = createFixtureDb();
});

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Fixture + preserved valid behavior / read-only / call order
// ---------------------------------------------------------------------------

test('valid 200 over the real adapter: auth -> expectedScope -> clock -> read, no writes, read-only handle refuses INSERT', async () => {
  assert.equal(base.applied.length, 70);
  assert.equal(base.applied[0], '0001_init');
  assert.equal(base.applied.at(-1), '0071_v8_marketplace_favorites_collections');

  const before = snapshotDb(base.dbPath);
  const { handler, calls } = makeHarness();
  const response = await handler(getRequest());
  const after = snapshotDb(base.dbPath);

  assert.equal(response.status, 200);
  assert.deepEqual(calls.order, ['authorize', 'expectedScope', 'now', 'read']);
  assert.equal(calls.authorize.length, 1);
  assert.equal(calls.authorize[0].length, 2);
  assert.equal(calls.authorize[0][0], MEMBER_CONTEXT);
  assert.equal(calls.authorize[0][1], PROJECT_MAIN);
  assert.equal(calls.expectedScope.length, 1);
  assert.equal(calls.expectedScope[0][0], MEMBER_CONTEXT);
  assert.equal(calls.expectedScope[0][1], PROJECT_MAIN);
  assert.equal(calls.now.length, 1);
  assert.equal(calls.now[0].length, 0);
  assert.equal(calls.read.length, 1);
  assert.equal(calls.read[0].length, 2);
  assert.equal(calls.read[0][0], PROJECT_MAIN);
  assert.deepEqual(calls.read[0][1], { now: NOW_ISO });

  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.body.schema, 'shall.projectGraphRoute.response.v1');
  assert.equal(response.body.readOnly, true);
  assert.equal(response.body.projectId, PROJECT_MAIN);
  assert.deepEqual(response.body.route, { method: 'GET', path: PROJECT_GRAPH_ROUTE_PATH });
  assert.deepEqual(response.body.graph.scope.authorizedProjectIds, [PROJECT_MAIN]);
  assert.deepEqual(response.body.graph.scope.authorizedWorkspaceIds, [WS_MAIN]);
  assert.deepEqual(response.body.graph.scope.authorizedRepositoryIds, [REPO_MAIN]);
  assert.equal(digestProjectDependencyGraph(response.body.graph), response.body.graph.digest);
  const projectNode = findProjectNode(response.body);
  assert.equal(projectNode.kind, 'project');
  assert.equal(projectNode.workspaceId, WS_MAIN);
  assert.equal(projectNode.repoId, REPO_MAIN);
  assert.equal(projectNode.name, 'W450 Main API');
  assert.ok(response.body.graph.nodes.some((node) => node.name === '@w450/main'),
    'a scoped package name containing one slash is not mistaken for an absolute path');
  assert.equal(JSON.stringify(response.body).includes(OTHER_WORKSPACE_NAME), false);
  assert.equal('provenanceDigest' in response.body, false, 'the bundle-only provenance digest is not echoed in the route response');
  assert.equal(Object.keys(response.body.provenance).includes('provenanceDigest'), false);

  assert.deepEqual(after, before, 'a successful handler read must not change DB bytes, directory entries or row counts');

  const db = new DatabaseSync(base.dbPath, { readOnly: true });
  let writeRejected = false;
  try {
    let threw = false;
    try {
      db.exec("INSERT INTO tenants (id, slug, name) VALUES ('w450-tamper', 'w450', 'W450 Tamper')");
    } catch {
      threw = true;
    }
    writeRejected = threw;
  } finally {
    db.close();
  }
  assert.equal(writeRejected, true, 'a read-only SQLite handle must refuse INSERT');
  assert.deepEqual(snapshotDb(base.dbPath), before, 'the refused INSERT must not change the database');
});

// ---------------------------------------------------------------------------
// 2. F1 — corrupt SQLite maps to 503 state_corrupt; errcode/cause preserved
// ---------------------------------------------------------------------------

test('F1: real corrupt SQLite stores map 503 state_corrupt, other unavailable stores stay state_unavailable, errcode/cause preserved', async () => {
  const badDir = mkdtempSync(join(tmpdir(), 'shall-w450-corrupt-'));
  tempDirs.push(badDir);
  const garbage = join(badDir, 'garbage.db');
  writeFileSync(garbage, 'this is definitely not a sqlite database file '.repeat(20));
  const empty = join(badDir, 'empty.db');
  writeFileSync(empty, '');
  const truncated = join(badDir, 'truncated.db');
  writeFileSync(truncated, readFileSync(base.dbPath).subarray(0, 4096));
  const directoryPath = join(badDir, 'a-directory.db');
  mkdirSync(directoryPath);
  const missingPath = join(badDir, 'missing.db');

  const cases = [
    ['garbage bytes (errcode 26)', garbage, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['truncated copy (errcode 26)', truncated, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['empty file (no schema, errcode 1)', empty, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['directory at the db path', directoryPath, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['non-existent db path', missingPath, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
  ];
  for (const [label, dbPath, expectedCode] of cases) {
    const { handler, calls } = makeHarness({
      readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
        dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
      ),
    });
    const response = await handler(getRequest());
    assert.equal(response.status, 503, label);
    assert.equal(response.body.code, expectedCode, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    const text = JSON.stringify(response.body);
    assert.equal(text.includes(badDir), false, label);
    assert.equal(text.includes('not a database'), false, label);
    assert.equal(text.includes('no such table'), false, label);
    assert.equal(text.includes('SQLITE'), false, label);
    assert.equal(calls.authorize.length, 1, label);
    assert.equal(calls.now.length, 1, label);
    assert.equal(calls.read.length, 1, label);
  }

  // The adapter wrapper is typed AND keeps the driver errcode + cause.
  const corruptFailure = await (async () => {
    try {
      loadBundle(PROJECT_MAIN, NOW_ISO, garbage);
      return null;
    } catch (error) {
      return error;
    }
  })();
  assert.ok(corruptFailure instanceof ProjectGraphAdapterError);
  assert.equal(corruptFailure.name, 'ProjectGraphAdapterError');
  assert.equal(corruptFailure.code, 'project_graph/sqlite_read_failed');
  assert.equal(corruptFailure.errcode, 26);
  assert.ok(corruptFailure.cause instanceof Error);
  assert.equal(corruptFailure.cause.errcode, 26);
  assert.match(corruptFailure.message, /not a database/i);

  const openFailure = await (async () => {
    try {
      loadBundle(PROJECT_MAIN, NOW_ISO, missingPath);
      return null;
    } catch (error) {
      return error;
    }
  })();
  assert.ok(openFailure instanceof ProjectGraphAdapterError);
  assert.equal(openFailure.code, 'project_graph/sqlite_open_failed');
  assert.equal(openFailure.errcode, 14);
  assert.ok(openFailure.cause instanceof Error);
  assert.equal(openFailure.cause.errcode, 14);

  // Route mapping from a typed wrapper with errcode/cause (not only raw fakes).
  const typedCases = [
    ['wrapped errcode 26', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W450 rawerr', { errcode: 26 }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['wrapped errcode 11', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W450 rawerr', { errcode: 11 }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['wrapped cause errcode 26', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W450 rawerr', { cause: Object.assign(new Error('W450 cause'), { errcode: 26 }) }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['wrapped corrupt message', new ProjectGraphAdapterError('project_graph/sqlite_open_failed', 'W450 file is not a database'), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['wrapped errcode 5', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W450 disk I/O error', { errcode: 5 }), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['plain sqlite_read_failed', new ProjectGraphAdapterError('project_graph/sqlite_read_failed', 'W450 read failed'), PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
  ];
  for (const [label, error, code] of typedCases) {
    const { handler } = makeHarness({ readProjectGraph: () => { throw error; } });
    const response = await handler(getRequest());
    assert.equal(response.status, 503, label);
    assert.equal(response.body.code, code, label);
    assert.equal(JSON.stringify(response.body).includes('W450 rawerr'), false, label);
  }
});

// ---------------------------------------------------------------------------
// 3. F2 — strict validator: types, enums, string bounds
// ---------------------------------------------------------------------------

test('F2: malformed reader bundle types/enums/name bounds are rejected with 500 invalid_reader_result even after a re-sealed graph digest', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle); // attacker can recompute the unkeyed graph digest
    const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    expectInvalidReader(response, label);
    assert.equal(calls.now.length, 1, label);
    assert.equal(calls.read.length, 1, label);
  };
  const node0 = (bundle) => bundle.graph.nodes[0];
  const projectNode = (bundle) => bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));

  await reject('node.stale is a string', (bundle) => { projectNode(bundle).stale = 'yes'; });
  await reject('node.visibility.authorized is a string', (bundle) => { node0(bundle).visibility.authorized = 'yes'; });
  await reject('node.visibility.policy is not authorized_scope_only', (bundle) => { node0(bundle).visibility.policy = 'all_visible'; });
  await reject('node.kind is an invalid enum', (bundle) => { node0(bundle).kind = 'bogus_kind'; });
  await reject('edge.kind is an invalid enum', (bundle) => { bundle.graph.edges[0].kind = 'bogus_kind'; });
  await reject('edge.confidence is an invalid enum', (bundle) => { bundle.graph.edges[0].confidence = 'certain'; });
  await reject('edge.confidenceRank disagrees with confidence', (bundle) => { bundle.graph.edges[0].confidenceRank = 99; });
  await reject('edge.source.kind is not a string', (bundle) => { bundle.graph.edges[0].source.kind = 7; });
  await reject('edge.pinnedRevision is a number', (bundle) => { bundle.graph.edges[0].pinnedRevision = 7; });
  await reject('edge.staleReasons is not an array', (bundle) => { bundle.graph.edges[0].staleReasons = 'never_validated'; });
  await reject('node.name is 5000 characters', (bundle) => { node0(bundle).name = 'n'.repeat(5000); });
  await reject('node.repoId is a number', (bundle) => { node0(bundle).repoId = 5; });
  await reject('node.path is an object', (bundle) => { node0(bundle).path = { file: 'package.json' }; });
  await reject('node.owner is an empty string', (bundle) => { node0(bundle).owner = ''; });
  await reject('node.lastValidatedAt is not an ISO instant', (bundle) => { node0(bundle).lastValidatedAt = 'not-a-date'; });
  await reject('node.metadata has a nested object value', (bundle) => { node0(bundle).metadata = { nested: { value: 1 } }; });
  await reject('node.testCommands contains a number', (bundle) => { node0(bundle).testCommands = [7]; });
  await reject('node.unknowns is not sorted/unique', (bundle) => { node0(bundle).unknowns = ['b', 'a']; });
  await reject('visibility.ownershipGrantsVisibility is true', (bundle) => { bundle.graph.visibility.ownershipGrantsVisibility = true; });
  await reject('visibility.restrictedScopePrecedence is false', (bundle) => { bundle.graph.visibility.restrictedScopePrecedence = false; });
  await reject('ownership.policy is not metadata_only_separate_from_visibility', (bundle) => { bundle.graph.ownership.policy = 'visible_owner'; });
  await reject('policy.staleAfterDays is negative', (bundle) => { bundle.graph.policy.staleAfterDays = -1; });
});

// ---------------------------------------------------------------------------
// 4. F2 — counts, duplicate ids, referential ids and derived fields
// ---------------------------------------------------------------------------

test('F2: duplicate ids, contradictory counts, dangling references and un-derived flags are rejected', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    expectInvalidReader(await handler(getRequest()), label);
  };

  await reject('duplicate edge id', (bundle) => { bundle.graph.edges.push(cloneJson(bundle.graph.edges[0])); });
  await reject('summary.nodeCount disagrees with nodes.length', (bundle) => { bundle.graph.summary.nodeCount += 1; });
  await reject('summary.edgeCount disagrees with edges.length', (bundle) => { bundle.graph.summary.edgeCount += 1; });
  await reject('summary.nodesByKind.project is inflated', (bundle) => { bundle.graph.summary.nodesByKind.project += 1; });
  await reject('summary.confidence.declared is inflated', (bundle) => { bundle.graph.summary.confidence.declared += 1; });
  await reject('summary.unknownConfidenceEdgeCount is wrong', (bundle) => { bundle.graph.summary.unknownConfidenceEdgeCount += 1; });
  await reject('summary.ownedNodeCount is inflated', (bundle) => { bundle.graph.summary.ownedNodeCount += 1; });
  await reject('summary.unownedNodeCount is wrong', (bundle) => { bundle.graph.summary.unownedNodeCount += 1; });
  await reject('summary.cycleCount is wrong', (bundle) => { bundle.graph.summary.cycleCount = 1; });
  await reject('visibility.visibleNodeCount disagrees with nodes.length', (bundle) => { bundle.graph.visibility.visibleNodeCount += 1; });
  await reject('staleNodeIds has a dangling id', (bundle) => {
    bundle.graph.staleness.staleNodeIds.push('node-does-not-exist');
    bundle.graph.staleness.staleNodeCount += 1;
  });
  await reject('staleEdgeIds has a dangling id', (bundle) => {
    bundle.graph.staleness.staleEdgeIds = ['edge-does-not-exist'];
    bundle.graph.staleness.staleEdgeCount = 1;
  });
  await reject('ownership.byOwner references a non-existent node', (bundle) => {
    bundle.graph.ownership.byOwner = [{ owner: 'evil-owner', nodeIds: ['does-not-exist'] }];
  });
  await reject('ownership.unownedNodeIds misses a node and is not sorted', (bundle) => {
    bundle.graph.ownership.unownedNodeIds = bundle.graph.ownership.unownedNodeIds.slice(1).sort().reverse();
  });
  await reject('cycle references non-existent nodes/edges', (bundle) => {
    bundle.graph.cycles = [{ id: 'cycle-1', nodeIds: ['does-not-exist'], edgeIds: ['does-not-exist'], length: 1, selfLoop: false }];
  });
  await reject('node.stale is true without staleReasons', (bundle) => { bundle.graph.nodes[0].stale = true; });
  await reject('node.inCycle is true with no computed cycle', (bundle) => { bundle.graph.nodes[0].inCycle = true; });
  await reject('edge.stale disagrees with staleReasons', (bundle) => { bundle.graph.edges[0].stale = !bundle.graph.edges[0].stale; });
  await reject('edge is missing its required derived unknown token', (bundle) => {
    bundle.graph.edges.find((edge) => edge.kind === 'depends_on').unknowns = [];
  });
  await reject('edge from/to references an unknown node', (bundle) => { bundle.graph.edges[0].to = 'node-does-not-exist'; });
  await reject('duplicate node id', (bundle) => { bundle.graph.nodes.push(cloneJson(bundle.graph.nodes[0])); });
  await reject('a second project node is added', (bundle) => {
    const extra = cloneJson(bundle.graph.nodes.find((node) => node.kind === 'project'));
    extra.id = 'project:p-w450-second';
    bundle.graph.nodes.push(extra);
    bundle.graph.nodes.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  });
});

// ---------------------------------------------------------------------------
// 5. F2 — provenance bounds are semantically checked AND digest-covered
// ---------------------------------------------------------------------------

test('F2: provenance counts/notes are bounded, graph-consistent and covered by the provenance digest', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  assert.equal(valid.provenanceDigest, digestProjectGraphProvenance(valid.provenance));
  assert.match(valid.provenanceDigest, /^[0-9a-f]{64}$/);

  const reject = async (label, mutate, { resealProvenance: reseal = false } = {}) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    if (reseal) resealProvenance(bundle);
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    expectInvalidReader(await handler(getRequest()), label);
  };

  // A provenance change without re-sealing its digest is caught by the digest.
  await reject('appended provenance note without re-sealing provenanceDigest', (bundle) => {
    bundle.provenance.notes.push('W450_PROVENANCE_NOTE_SENTINEL');
  });
  await reject('provenance.mapped.nodes +1 without re-sealing provenanceDigest', (bundle) => {
    bundle.provenance.mapped.nodes += 1;
  });
  await reject('negative provenance counter without re-sealing provenanceDigest', (bundle) => {
    bundle.provenance.scope.excludedProjects = -1;
  });

  // Even with a recomputed provenanceDigest, bounds and graph consistency hold.
  await reject('negative provenance counter (re-sealed provenanceDigest)', (bundle) => {
    bundle.provenance.scope.excludedProjects = -1;
  }, { resealProvenance: true });
  await reject('provenance.mapped.nodes mismatch (re-sealed provenanceDigest)', (bundle) => {
    bundle.provenance.mapped.nodes += 1;
  }, { resealProvenance: true });
  await reject('provenance.observations.supplied is negative (re-sealed provenanceDigest)', (bundle) => {
    bundle.provenance.observations.supplied = -1;
  }, { resealProvenance: true });
  await reject('provenance.observations.supplied != authorized + excluded', (bundle) => {
    bundle.provenance.observations.supplied += 1;
  }, { resealProvenance: true });
  await reject('provenance.observations.manifest counts do not sum to authorized', (bundle) => {
    bundle.provenance.observations.missingManifest += 1;
  }, { resealProvenance: true });
  await reject('provenance.scope.projects disagrees with project nodes', (bundle) => {
    bundle.provenance.scope.projects += 1;
  }, { resealProvenance: true });
  await reject('provenance.scope.repositories disagrees with repository nodes', (bundle) => {
    bundle.provenance.scope.repositories += 1;
  }, { resealProvenance: true });
  await reject('provenance.mapped.manifestNodes disagrees with manifest nodes', (bundle) => {
    bundle.provenance.mapped.manifestNodes += 1;
  }, { resealProvenance: true });
  await reject('provenance.mapped.contractNodes disagrees with contract nodes', (bundle) => {
    bundle.provenance.mapped.contractNodes += 1;
  }, { resealProvenance: true });
  await reject('provenance.mapped.packageDependencyEdges disagrees with depends_on edges', (bundle) => {
    bundle.provenance.mapped.packageDependencyEdges += 1;
  }, { resealProvenance: true });
  await reject('provenance.mapped.contractConsumptionEdges disagrees with contract edges', (bundle) => {
    bundle.provenance.mapped.contractConsumptionEdges += 1;
  }, { resealProvenance: true });
  await reject('a provenance note exceeds the 500-char bound', (bundle) => {
    bundle.provenance.notes.push('x'.repeat(501));
  }, { resealProvenance: true });
  await reject('a provenance counter is not a safe integer', (bundle) => {
    bundle.provenance.scope.projects = Number.MAX_SAFE_INTEGER + 1;
  }, { resealProvenance: true });

  // The digest field itself is part of the strict key/type allowlist.
  await reject('provenanceDigest is missing', (bundle) => { delete bundle.provenanceDigest; });
  await reject('provenanceDigest is uppercase hex', (bundle) => { bundle.provenanceDigest = bundle.provenanceDigest.toUpperCase(); });
  await reject('provenanceDigest is not a digest', (bundle) => { bundle.provenanceDigest = 'z'.repeat(64); });
  await reject('provenanceDigest does not match provenance', (bundle) => { bundle.provenanceDigest = '0'.repeat(64); });
});

// ---------------------------------------------------------------------------
// 6. F3 — structural single-project scope binding
// ---------------------------------------------------------------------------

test('F3: foreign workspace/repository scope ids and foreign node scope ids are rejected', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const reject = async (label, mutate) => {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    expectInvalidReader(await handler(getRequest()), label);
  };

  await reject('scope.authorizedWorkspaceIds is the foreign workspace', (bundle) => {
    bundle.graph.scope.authorizedWorkspaceIds = [WS_OTHER];
  });
  await reject('scope.authorizedWorkspaceIds adds the foreign workspace', (bundle) => {
    bundle.graph.scope.authorizedWorkspaceIds.push(WS_OTHER);
  });
  await reject('scope.authorizedWorkspaceIds is empty', (bundle) => {
    bundle.graph.scope.authorizedWorkspaceIds = [];
  });
  await reject('scope.authorizedRepositoryIds adds the foreign repository', (bundle) => {
    bundle.graph.scope.authorizedRepositoryIds.push(REPO_OTHER);
  });
  await reject('scope.authorizedRepositoryIds is unsorted/duplicated', (bundle) => {
    bundle.graph.scope.authorizedRepositoryIds = [REPO_MAIN, REPO_MAIN];
  });
  await reject('project node carries the foreign workspaceId', (bundle) => {
    findProjectNode(bundle).workspaceId = WS_OTHER;
  });
  await reject('project node carries the foreign repoId', (bundle) => {
    findProjectNode(bundle).repoId = REPO_OTHER;
  });
  await reject('workspace node carries the foreign workspaceId', (bundle) => {
    bundle.graph.nodes.find((node) => node.kind === 'workspace').workspaceId = WS_OTHER;
  });
  await reject('repository node carries the foreign repoId', (bundle) => {
    bundle.graph.nodes.find((node) => node.kind === 'repository').repoId = REPO_OTHER;
  });
  await reject('a non-workspace node has a null projectId', (bundle) => {
    bundle.graph.nodes[0].projectId = null;
  });

  // Real source-row tamper: projects.workspace_id -> other workspace. The
  // adapter bundle is structurally self-consistent, so the trusted
  // expectedProjectScope anchor is what must reject it.
  const { dbPath } = copyBaseDb('shall-w450-tamper-link-');
  withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?')
    .run(WS_OTHER, PROJECT_MAIN));
  const tamperedBundle = loadBundle(PROJECT_MAIN, NOW_ISO, dbPath);
  assert.deepEqual(tamperedBundle.graph.scope.authorizedWorkspaceIds, [WS_OTHER],
    'the tampered source row produces an internally consistent bundle with the other workspace');
  assert.equal(JSON.stringify(tamperedBundle).includes(OTHER_WORKSPACE_NAME), true);

  const { handler, calls } = makeHarness({
    readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
    ),
  });
  const response = await handler(getRequest());
  expectInvalidReader(response, 'source-row workspace tamper with trusted expectedProjectScope');
  assert.equal(JSON.stringify(response.body).includes(OTHER_WORKSPACE_NAME), false);
  assert.equal(JSON.stringify(response.body).includes(WS_OTHER), false);
  assert.equal(calls.read.length, 1);

  // Without a trusted anchor only structural consistency can be checked.
  const unanchored = makeHarness({
    expectedProjectScope: null,
    readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
    ),
  });
  const unanchoredResponse = await unanchored.handler(getRequest());
  assert.equal(unanchoredResponse.status, 200,
    'documented limit: a structurally self-consistent tampered link needs the trusted expectedProjectScope injection');

  // A bad expected-scope result fails closed before the clock or the reader.
  for (const [label, value] of [
    ['null', null],
    ['missing repository list', { authorizedWorkspaceIds: [WS_MAIN] }],
    ['empty workspace list', { authorizedWorkspaceIds: [], authorizedRepositoryIds: [] }],
    ['two workspaces', { authorizedWorkspaceIds: [WS_MAIN, WS_OTHER], authorizedRepositoryIds: [REPO_MAIN] }],
    ['non-string id', { authorizedWorkspaceIds: [7], authorizedRepositoryIds: [] }],
  ]) {
    const { handler: badHandler, calls: badCalls } = makeHarness({ expectedProjectScope: () => value });
    const bad = await badHandler(getRequest());
    assert.equal(bad.status, 500, label);
    assert.equal(bad.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration, label);
    assert.equal(badCalls.now.length, 0, label);
    assert.equal(badCalls.read.length, 0, label);
  }
});

// ---------------------------------------------------------------------------
// 7. F4 — positive content safety net for path forms and tokens
// ---------------------------------------------------------------------------

test('F4: absolute paths (/workspace, /Users), D:/, tilde, UNC, file:/ URIs and credential tokens are withheld', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const withProjectName = (name) => {
    const bundle = cloneJson(valid);
    findProjectNode(bundle).name = name;
    return resealGraph(bundle);
  };
  const unsafeNames = [
    ['unlisted POSIX root /workspace', '/workspace/w450/private/x'],
    ['Windows drive with forward slashes D:/', 'D:/data/w450/private/x'],
    ['tilde home path', '~/private-folder/x'],
    ['file:/ URI', 'file:/w450/private/x'],
    ['file:// URI', 'file:///w450/private/x'],
    ['absolute /Users path', '/Users/w450/private/secret-project.db'],
    ['UTF-8 UNC path', '\\\\server\\share\\w450-secret'],
    ['GitHub token', RAW_TOKEN],
    ['npm token', NPM_TOKEN],
  ];
  for (const [label, name] of unsafeNames) {
    const { handler, calls } = makeHarness({ readProjectGraph: async () => withProjectName(name) });
    const response = await handler(getRequest());
    assert.equal(response.status, 500, label);
    assert.deepEqual(response.body, {
      error: 'project graph response withheld: unsafe content detected',
      code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
    }, label);
    assert.equal(JSON.stringify(response.body).includes(name), false, label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    assert.equal(calls.now.length, 1, label);
    assert.equal(calls.read.length, 1, label);
  }

  // Persisted source row: projects.name = /workspace/...
  const { dbPath } = copyBaseDb('shall-w450-tamper-path-');
  withWritableDb(dbPath, (db) => db.prepare('UPDATE projects SET name = ? WHERE id = ?')
    .run(TAMPERED_PATH_NAME, PROJECT_MAIN));
  const { handler } = makeHarness({
    readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
    ),
  });
  const response = await handler(getRequest());
  assert.equal(response.status, 500);
  assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse);
  assert.equal(JSON.stringify(response.body).includes(TAMPERED_PATH_NAME), false);
});

// ---------------------------------------------------------------------------
// 8. Preserved auth / method / id gates and failure ordering
// ---------------------------------------------------------------------------

test('preserved gates: 401 -> 405 -> 400 -> authz -> expectedScope -> clock -> read, fixed bodies, no clock/read on failure', async () => {
  const cases = [
    ['missing auth', { authContext: null }, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, false],
    ['malformed auth context', { authContext: { kind: 'session', principal: {}, session: {} } }, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, false],
    ['POST with auth', { method: 'POST' }, 405, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed, false],
    ['POST without auth', { method: 'POST', authContext: null }, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, false],
    ['malformed project id', { projectId: '../other' }, 400, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId, false],
    ['foreign project', { projectId: PROJECT_OTHER }, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, false],
  ];
  for (const [label, overrides, status, code, readExpected] of cases) {
    const { handler, calls } = makeHarness();
    const response = await handler(getRequest(overrides));
    assert.equal(response.status, status, label);
    assert.equal(response.body.code, code, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    if (status === 405) assert.equal(response.headers.allow, 'GET', label);
    assert.equal(calls.read.length, readExpected ? 1 : 0, label);
    if (status !== 404) {
      assert.equal(calls.now.length, 0, label);
    } else {
      // defaultAuthorize denies PROJECT_OTHER; expectedScope/clock/read never run
      assert.equal(calls.now.length, 0, label);
      assert.equal(calls.expectedScope.length, 0, label);
    }
    if (status === 400 || status === 401 || status === 405) assert.equal(calls.authorize.length, 0, label);
  }

  // An explicit 403 denial maps to authz/forbidden.
  const forbidden = makeHarness({ authorizeProject: () => ({ allowed: false, status: 403, code: 'authz/forbidden' }) });
  const forbiddenResponse = await forbidden.handler(getRequest());
  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenResponse.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden);
  assert.equal(forbidden.calls.now.length, 0);
  assert.equal(forbidden.calls.read.length, 0);

  // A throwing trusted expectedProjectScope fails closed before clock/read.
  const throwingScope = makeHarness({ expectedProjectScope: () => { throw new Error('W450 expected scope secret'); } });
  const throwingResponse = await throwingScope.handler(getRequest());
  assert.equal(throwingResponse.status, 500);
  assert.equal(throwingResponse.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError);
  assert.equal(JSON.stringify(throwingResponse.body).includes('W450 expected scope secret'), false);
  assert.equal(throwingScope.calls.now.length, 0);
  assert.equal(throwingScope.calls.read.length, 0);
});

// ---------------------------------------------------------------------------
// 9. Valid variants stay accepted (no over-strict validator regressions)
// ---------------------------------------------------------------------------

test('valid adapter variants stay 200: a project with no observations and a project with multiple repositories', async () => {
  const noObsBundle = buildProjectGraphFromSqlite(
    base.dbPath, { authorizedProjectIds: [PROJECT_MAIN] }, null, { now: NOW_ISO },
  );
  const noObsNode = noObsBundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
  assert.deepEqual(noObsNode.unknowns, ['package_manifest_missing']);
  assert.equal(noObsBundle.graph.nodes.some((node) => node.kind === 'manifest'), false);
  assert.equal(noObsBundle.provenance.observations.authorized, 0);
  assert.equal(noObsBundle.provenance.observations.projectsWithoutObservation, 1);
  const noObs = makeHarness({ readProjectGraph: async () => noObsBundle });
  const noObsResponse = await noObs.handler(getRequest());
  assert.equal(noObsResponse.status, 200);
  assert.equal(noObsResponse.body.graph.summary.nodeCount, 3);
  assert.equal(noObsResponse.body.provenance.observations.supplied, 0);

  // A second repository for the same project is authorized and validated.
  const { dbPath } = copyBaseDb('shall-w450-multi-repo-');
  const extraRepo = 'repo-w450-extra';
  withWritableDb(dbPath, (db) => db.prepare(
    'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(extraRepo, PROJECT_MAIN, 'github', 'acme', 'extra', 'https://example.invalid/acme/extra.git', 'main', '/tmp/w450-extra'));
  const multiRepoBundle = buildProjectGraphFromSqlite(
    dbPath, { authorizedProjectIds: [PROJECT_MAIN] }, OBSERVATIONS, { now: NOW_ISO },
  );
  const expectedRepos = [REPO_MAIN, extraRepo].sort();
  assert.deepEqual(multiRepoBundle.graph.scope.authorizedRepositoryIds, expectedRepos);
  assert.equal(multiRepoBundle.graph.nodes.filter((node) => node.kind === 'repository').length, 2);
  assert.equal(multiRepoBundle.graph.scope.authorizedWorkspaceIds.length, 1);
  const multi = makeHarness({
    expectedProjectScope: () => ({
      authorizedWorkspaceIds: [WS_MAIN],
      authorizedRepositoryIds: expectedRepos,
    }),
    readProjectGraph: (projectId, opts) => buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, OBSERVATIONS, opts,
    ),
  });
  const multiResponse = await multi.handler(getRequest());
  assert.equal(multiResponse.status, 200);
  assert.deepEqual(multiResponse.body.graph.scope.authorizedRepositoryIds, expectedRepos);
  assert.equal(multiResponse.body.provenance.mapped.repositories, 2);
});

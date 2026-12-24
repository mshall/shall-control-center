// V7.1 P1-08 / SW-476/P1-08/R05 — INDEPENDENT validation of the SW-470
// project-graph-route bare-root safety-net fix (w460-R1).
//
// VALIDATION ONLY. This file is NEW; no source/runtime/test/doc is edited.
// Subject: apps/local-runtime/src/projectGraphRoute.js at base 84a4d5d8 (merge
// of the SW-470 fix commit e2fc5c4c). The fix rejects every response string
// value or object key that begins with "/" instead of relying on the two old
// path patterns (which missed "/", "/workspace", "/Users", "/tmp", "/etc").
//
// This is an independent harness: its own w476 fixture ids, its own auth /
// reader fixtures, own assertions and own evidence bookkeeping. It was written
// from the w470 fix record, the w460 R1 finding, the route contract comments
// and the route source, not by reusing the SW-470 regression file.
//
// Fresh temp SQLite files use all 70 real shall-store migrations and synthetic
// tenant/org/2-workspace/2-project/2-repository rows plus synthetic server-side
// package/contract observations only. No owner database, real account, IdP,
// cookie, network, live server or real credential is used. Temp dirs are
// removed in after().
//
// Covered:
//   - "/", "/workspace", "/Users", "/tmp", "/etc", "/workspace/x" as a node
//     name (project/workspace/repository), metadata key, metadata value and
//     testCommands entry on every node kind -> fixed 500 unsafe_response with
//     the value absent from the response body
//   - persisted projects.name = "/workspace" through the real adapter and a
//     copied temp SQLite DB -> 500 unsafe_response, not echoed, DB bytes/rows
//     unchanged
//   - all 17 prior w460 F4 forms (POSIX paths, drives, tilde, file:/https/
//     UNC, GitHub/npm/Slack/AWS/Stripe-shaped tokens) still reject -> 500
//   - benign "@w460/main", "acme/main" and mid-string-slash names/metadata
//     stay 200 after digest re-seal
//   - valid 200, 401/404/405/403/400 gates and zero clock/read on gates
//   - every negative probe re-seals the unkeyed graph digest so the rejection
//     is the content safety net, not a stale digest; a stale-digest control
//     still maps to invalid_reader_result; re-sealed provenance notes covered
//   - route/adapter/core source digests recorded and re-checked: no source
//     change was made by this validation
//
// Evidence output is opt-in and is never written by a default focused run:
//   SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE=<path> \
//     node --test apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js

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

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { digestProjectDependencyGraph } from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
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
} from '../src/projectGraphRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const ROUTE_SOURCE_PATH = join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'projectGraphRoute.js');
const ADAPTER_SOURCE_PATH = join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'projectGraphAdapter.js');
const CORE_SOURCE_PATH = join(REPO_ROOT, 'packages', 'shall-product', 'src', 'projectDependencyGraph.js');
const SRC_DIR = join(REPO_ROOT, 'apps', 'local-runtime', 'src');
const EVIDENCE_RAW = process.env.SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(EVIDENCE_RAW) : null;

const TASK = 'SW-476/P1-08/R05';
const WORKER = 'w476-graph-root-audit';
const BRANCH = 'swarm/v71-p108-project-graph-route-root-names-validation';
const WORKTREE = '.worktrees/worker-476-graph-root-audit';
const BASE_COMMIT = '84a4d5d8c5f33813605493822fd4e486c8f0b5a8';
const FIX_COMMIT = 'e2fc5c4cb09c7548e9ebde0966e8fc936dc37c30';
const TREE = 'tree-5b69afa374319480';
const NEW_FILES = [
  'apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js',
  'docs/implementation/workstreams/v71-p108-project-graph-route-root-names-validation.md',
  'reports/evidence/v71-p108-project-graph-route-root-names-validation-2026-12-23.json',
];

// SHA-256 of the unmodified source files at base 84a4d5d8 (computed in the
// assigned worktree before any validation file existed). Re-checked after the
// focused run to prove this validation run rewrote no source byte.
const BASE_SOURCE_DIGESTS = Object.freeze({
  'apps/local-runtime/src/projectGraphRoute.js': 'bef78cf9de2ef1b4878b3ceb1992cf5b7090389aab9438bdec88375a712d7698',
  'apps/local-runtime/src/projectGraphAdapter.js': 'b72369ce64ffa4ff8a40be16bc575474d9e1728e83cf6dbe14eaef44bcf5761a',
  'packages/shall-product/src/projectDependencyGraph.js': '7940bd6f52c0c6052bcc389a959a8657a5bc5a3e2d67150d196a89036181ab9b',
});

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const TENANT = 'tenant-w476';
const ORG = 'org-w476';
const WS_MAIN = 'ws-w476-main';
const WS_OTHER = 'ws-w476-other';
const PROJECT_MAIN = 'p-w476-main';
const PROJECT_OTHER = 'p-w476-other';
const REPO_MAIN = 'repo-w476-main';
const REPO_OTHER = 'repo-w476-other';
const MAIN_PROJECT_NAME = 'W476 Root Validation API';
const OTHER_WORKSPACE_NAME = 'W476 FOREIGN WORKSPACE SENTINEL';
const OTHER_PROJECT_NAME = 'W476 Other API';
const DESCRIPTION_SENTINEL = 'W476_MAIN_DESCRIPTION_SENTINEL';
const PROJECT_PATH_SENTINEL = '/tmp/W476_MAIN_REPO_PATH_SENTINEL';
const REPO_LOCAL_PATH_SENTINEL = '/tmp/W476_MAIN_REPO_LOCAL_PATH_SENTINEL';
const DOMAIN_SENTINEL = 'w476-main.invalid';

// Credential-shaped fixture values are assembled at runtime so the repository
// secret scanner never sees a literal token.
const RAW_TOKEN = ['ghp', 'W476SyntheticTokenABCDEFGH1234567890'].join('_');
const NPM_TOKEN = ['npm', 'W476SyntheticTokenABCDEFGH1234567890'].join('_');
const XOXB_TOKEN = ['xoxb', '476000000000-W476SyntheticToken'].join('-');
const AWS_KEY = ['AKIA', 'W476ABCDEFGHIJKL'].join('');
const STRIPE_KEY = ['sk_live', 'W476SyntheticStripeKey1234'].join('_');

const MEMBER_ACCOUNT = 'acct-w476-member';
const MEMBER_USER = 'user-w476-member';
const EXPECTED_SCOPE = Object.freeze({
  authorizedWorkspaceIds: Object.freeze([WS_MAIN]),
  authorizedRepositoryIds: Object.freeze([REPO_MAIN]),
});

const ROOTS = Object.freeze(['/', '/workspace', '/Users', '/tmp', '/etc', '/workspace/x']);

const PRIOR_F4_FORMS = Object.freeze([
  ['POSIX /workspace path', '/workspace/w476/private/x'],
  ['POSIX /Users path', '/Users/w476/private/secret-project.db'],
  ['POSIX /data path', '/data/w476/private/x'],
  ['POSIX /usr path', '/usr/w476/private/x'],
  ['Windows drive with forward slashes', 'D:/data/w476/private/x'],
  ['Windows drive with backslashes', 'D:\\data\\w476\\private\\x'],
  ['tilde home path with forward slash', '~/private-folder/x'],
  ['tilde home path with backslash', '~\\private-folder\\x'],
  ['file single-slash URI', 'file:/w476/private/x'],
  ['file triple-slash URI', 'file:///w476/private/x'],
  ['https URI', 'https://w476.invalid/private/x'],
  ['UNC path', '\\\\server\\share\\w476-secret'],
  ['GitHub token', RAW_TOKEN],
  ['npm token', NPM_TOKEN],
  ['Slack token', XOXB_TOKEN],
  ['AWS access key id', AWS_KEY],
  ['Stripe live key', STRIPE_KEY],
]);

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
      name: '@w476/main',
      version: '1.2.0',
      dependencies: { '@w476/helper': '^1.0.0' },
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
    packageJson: { name: '@w476/other', version: '0.9.0' },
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
    writer.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w476', 'W476 Tenant');
    writer.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W476 Org');
    const insertWorkspace = writer.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)');
    insertWorkspace.run(WS_MAIN, ORG, 'W476 Main Workspace');
    insertWorkspace.run(WS_OTHER, ORG, OTHER_WORKSPACE_NAME);
    const insertProject = writer.prepare(
      'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertProject.run(PROJECT_MAIN, WS_MAIN, MAIN_PROJECT_NAME, 'Main Product', DESCRIPTION_SENTINEL,
      DOMAIN_SENTINEL, 'existing', 'https://w476-user:w476-pass@example.invalid/acme/main.git',
      PROJECT_PATH_SENTINEL);
    insertProject.run(PROJECT_OTHER, WS_OTHER, OTHER_PROJECT_NAME, 'Other Product', 'W476_OTHER_DESCRIPTION_SENTINEL',
      'w476-other.invalid', 'existing', 'https://example.invalid/acme/other.git', '/tmp/w476-other-path');
    const insertRepo = writer.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertRepo.run(REPO_MAIN, PROJECT_MAIN, 'github', 'acme', 'main',
      'https://example.invalid/acme/main.git', 'main', REPO_LOCAL_PATH_SENTINEL);
    insertRepo.run(REPO_OTHER, PROJECT_OTHER, 'github', 'acme', 'other',
      'https://example.invalid/acme/other.git', 'main', '/tmp/w476-other-repo');
  } finally {
    writer.close();
  }
}

function createFixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w476-project-graph-route-root-names-validation-'));
  tempDirs.push(dir);
  const dbPath = join(dir, 'graph.db');
  const setup = new DatabaseSync(dbPath);
  let applied;
  try {
    setup.exec('PRAGMA journal_mode = WAL');
    applied = migrate(setup);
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

function loadBundle(dbPath = base.dbPath) {
  return buildProjectGraphFromSqlite(
    dbPath, { authorizedProjectIds: [PROJECT_MAIN] }, OBSERVATIONS, { now: NOW_ISO },
  );
}

function defaultAuthorize(authContext, projectId) {
  if (projectId === PROJECT_MAIN && authContext?.principal?.accountId === MEMBER_ACCOUNT) {
    return { allowed: true, type: 'project', id: projectId, action: 'read' };
  }
  return { allowed: false, status: 404, code: 'authz/not-found', message: 'project not found for this principal' };
}

function makeHarness(overrides = {}) {
  const calls = {
    authorize: [], expectedScope: [], now: [], read: [], order: [],
  };
  const handler = createProjectGraphRouteHandler({
    authorizeProject: async (...args) => {
      calls.authorize.push(args);
      calls.order.push('authorize');
      return (overrides.authorizeProject ?? defaultAuthorize)(...args);
    },
    expectedProjectScope: async (...args) => {
      calls.expectedScope.push(args);
      calls.order.push('expectedScope');
      return (overrides.expectedProjectScope ?? (() => EXPECTED_SCOPE))(...args);
    },
    readProjectGraph: async (...args) => {
      calls.read.push(args);
      calls.order.push('read');
      return (overrides.readProjectGraph ?? (() => loadBundle()))(...args);
    },
    now: () => {
      calls.now.push([]);
      calls.order.push('now');
      return overrides.now ? overrides.now() : NOW;
    },
  });
  return { handler, calls };
}

function getRequest(overrides = {}) {
  return {
    method: PROJECT_GRAPH_ROUTE_METHOD, authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN, ...overrides,
  };
}

function nodeOfKind(bundle, kind) {
  return bundle.graph.nodes.find((node) => node.kind === kind);
}

function findProjectNode(bundle) {
  return bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
}

function resealGraph(bundle) {
  const before = bundle.graph.digest;
  bundle.graph.digest = digestProjectDependencyGraph(bundle.graph);
  return { before, after: bundle.graph.digest };
}

function resealProvenance(bundle) {
  const before = bundle.provenanceDigest;
  bundle.provenanceDigest = digestProjectGraphProvenance(bundle.provenance);
  return { before, after: bundle.provenanceDigest };
}

function containsExactString(value, needle) {
  if (typeof value === 'string') return value === needle;
  if (Array.isArray(value)) return value.some((entry) => containsExactString(entry, needle));
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (key === needle || containsExactString(entry, needle)) return true;
    }
  }
  return false;
}

function expectUnsafe(response, value, label) {
  assert.equal(response.status, 500, label);
  assert.deepEqual(response.body, {
    error: 'project graph response withheld: unsafe content detected',
    code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
  }, label);
  assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
  if (value !== undefined) {
    if (value === '/') {
      // The fixed error code itself contains one "/" separator
      // (project_graph_route/unsafe_response), so the exact bare-root value is
      // asserted absent field-by-field rather than by raw substring.
      assert.equal(containsExactString(response.body, value), false, `${label}: bare "/" must not be a value or key`);
    } else {
      assert.equal(JSON.stringify(response.body).includes(value), false, `${label}: value must not echo`);
    }
  }
  return 'project_graph_route/unsafe_response';
}

function dbBytes(dbPath) {
  return sha256(readFileSync(dbPath));
}

function dirSnapshot(dir) {
  return readdirSync(dir).sort().map((name) => {
    const bytes = readFileSync(join(dir, name));
    return `${name}:${bytes.length}:${sha256(bytes)}`;
  });
}

function dbSnapshot(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const counts = {};
    for (const table of ['tenants', 'organizations', 'workspaces', 'projects', 'repositories']) {
      counts[table] = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
    }
    const projectName = db.prepare('SELECT name FROM projects WHERE id = ?').get(PROJECT_MAIN).name;
    return { bytes: dbBytes(dbPath), counts, projectName };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Evaluation bookkeeping (evidence is written only when the env path is set)
// ---------------------------------------------------------------------------

const evaluations = [];
const observed = {
  schema: {}, valid: {}, benign: {}, roots: {}, persisted: {}, f4: {}, digest: {}, gates: {}, source: {},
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
    throw error;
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
// 1. Fixture, static boundaries, source integrity
// ---------------------------------------------------------------------------

test('fixture: 70 real migrations, w476 synthetic seed rows; route unwired; imports only graph core + adapter', async () => {
  await evaluate('schema', 'fresh temp SQLite applies all 70 real migrations with w476 synthetic seed rows', async () => {
    assert.equal(base.applied.length, 70);
    assert.equal(base.applied[0], '0001_init');
    assert.equal(base.applied.at(-1), '0071_v8_marketplace_favorites_collections');
    const db = new DatabaseSync(base.dbPath, { readOnly: true });
    try {
      const counts = {};
      for (const table of ['tenants', 'organizations', 'workspaces', 'projects', 'repositories']) {
        counts[table] = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
      }
      assert.deepEqual(counts, { tenants: 1, organizations: 1, workspaces: 2, projects: 2, repositories: 2 });
      const tableCount = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'").get().c;
      observed.schema = {
        migrations: 70, first: base.applied[0], last: base.applied.at(-1), seededRows: counts, tableCount,
      };
      return { migrations: 70, counts, tableCount };
    } finally {
      db.close();
    }
  });

  await evaluate('schema', 'only the project graph wiring helper imports projectGraphRoute.js; app.js wires it indirectly; index.js does not mention it', async () => {
    const sourceFiles = walkJsFiles(SRC_DIR);
    const importers = [];
    for (const file of sourceFiles) {
      if (file === ROUTE_SOURCE_PATH) continue;
      if (/projectGraphRoute(?:\.js)?/.test(readFileSync(file, 'utf8'))) importers.push(file);
    }
    assert.deepEqual(importers, [join(SRC_DIR, 'v7ProjectGraphWiring.js')],
      'only the project graph wiring helper may import projectGraphRoute.js');
    const appText = readFileSync(join(SRC_DIR, 'app.js'), 'utf8');
    const indexText = readFileSync(join(SRC_DIR, 'index.js'), 'utf8');
    assert.equal(appText.includes('projectGraphRoute'), false);
    assert.equal(indexText.includes('projectGraphRoute'), false);
    const detail = {
      runtimeSourceFilesScanned: sourceFiles.length,
      importers, appMentionsRoute: false, indexMentionsRoute: false,
    };
    observed.schema.unwired = detail;
    return detail;
  });

  await evaluate('schema', 'route module imports only the graph core and the adapter', async () => {
    const source = readFileSync(ROUTE_SOURCE_PATH, 'utf8');
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    assert.equal(imports.length, 2);
    assert.ok(imports.some((specifier) => specifier.endsWith('packages/shall-product/src/projectDependencyGraph.js')));
    assert.ok(imports.some((specifier) => specifier === './projectGraphAdapter.js'));
    observed.schema.routeImports = imports;
    return { imports };
  });

  await evaluate('source', 'the three subject source files are byte-identical to base 84a4d5d8 (SHA-256)', async () => {
    const actual = {
      'apps/local-runtime/src/projectGraphRoute.js': sha256(readFileSync(ROUTE_SOURCE_PATH)),
      'apps/local-runtime/src/projectGraphAdapter.js': sha256(readFileSync(ADAPTER_SOURCE_PATH)),
      'packages/shall-product/src/projectDependencyGraph.js': sha256(readFileSync(CORE_SOURCE_PATH)),
    };
    assert.deepEqual(actual, { ...BASE_SOURCE_DIGESTS });
    observed.source = { baseCommit: BASE_COMMIT, digests: actual, unchanged: true };
    return { unchanged: true, digests: actual };
  });
});

// ---------------------------------------------------------------------------
// 2. Valid baseline 200 and digest/read-only integrity
// ---------------------------------------------------------------------------

test('valid: real SQLite -> adapter -> handler is 200, auth -> expectedScope -> clock -> read once, content-free, zero writes', async () => {
  await evaluate('valid', '200 response: exact v1 shape, single-project scope, verified-session actor, digest recomputed, provenanceDigest not echoed', async () => {
    const beforeDir = dirSnapshot(base.dir);
    const beforeDb = dbSnapshot(base.dbPath);
    const { handler, calls } = makeHarness();
    const response = await handler(getRequest());
    const afterDb = dbSnapshot(base.dbPath);
    const afterDir = dirSnapshot(base.dir);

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
    assert.deepEqual(Object.keys(body).sort(), [
      'schema', 'version', 'route', 'readOnly', 'actor', 'projectId', 'adapter', 'graph', 'provenance', 'limitations',
    ].sort());
    assert.ok(body.limitations.length >= 9);
    assert.equal(body.graph.summary.nodeCount, body.graph.nodes.length);
    assert.equal(findProjectNode({ graph: body.graph }).name, MAIN_PROJECT_NAME);
    assert.ok(body.graph.nodes.some((node) => node.name === '@w476/main'));
    assert.equal(nodeOfKind({ graph: body.graph }, 'repository').name, 'acme/main');

    assert.deepEqual(calls.order, ['authorize', 'expectedScope', 'now', 'read']);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.authorize[0].length, 2);
    assert.equal(calls.authorize[0][0], MEMBER_CONTEXT);
    assert.equal(calls.authorize[0][1], PROJECT_MAIN);
    assert.equal(calls.expectedScope.length, 1);
    assert.equal(calls.expectedScope[0][0], MEMBER_CONTEXT);
    assert.equal(calls.expectedScope[0][1], PROJECT_MAIN);
    assert.equal(calls.now.length, 1);
    assert.deepEqual(calls.now[0], []);
    assert.equal(calls.read.length, 1);
    assert.equal(calls.read[0].length, 2);
    assert.equal(calls.read[0][0], PROJECT_MAIN);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });

    assert.deepEqual(afterDb, beforeDb, 'a 200 read must not change DB bytes, rows or the main project name');
    assert.deepEqual(afterDir, beforeDir, 'a 200 read must not add/remove files in the DB directory');

    observed.valid = {
      status: 200,
      nodeCount: body.graph.nodes.length,
      edgeCount: body.graph.edges.length,
      digest: body.graph.digest,
      actor: body.actor,
      order: calls.order,
      authorizeCalls: calls.authorize.length,
      expectedScopeCalls: calls.expectedScope.length,
      clockCalls: calls.now.length,
      readCalls: calls.read.length,
      readOnlySnapshotEqual: true,
      provenanceDigestEchoed: 'provenanceDigest' in body,
    };
    return observed.valid;
  });

  await evaluate('valid', 'baseline is content-free: persisted descriptions, path/domain sentinels, foreign names and credential sentinels are absent', async () => {
    const response = await (makeHarness()).handler(getRequest());
    assert.equal(response.status, 200);
    const text = JSON.stringify(response.body);
    const sentinels = [
      DESCRIPTION_SENTINEL, PROJECT_PATH_SENTINEL, REPO_LOCAL_PATH_SENTINEL, DOMAIN_SENTINEL,
      OTHER_WORKSPACE_NAME, OTHER_PROJECT_NAME, RAW_TOKEN, NPM_TOKEN, 'example.invalid',
    ];
    for (const sentinel of sentinels) {
      assert.equal(text.includes(sentinel), false, `baseline response must not contain ${sentinel}`);
    }
    for (const foreign of [WS_OTHER, PROJECT_OTHER, REPO_OTHER, 'W476_OTHER_DESCRIPTION_SENTINEL']) {
      assert.equal(text.includes(foreign), false, `foreign scope id ${foreign} must not appear`);
    }
    observed.valid.sentinelsChecked = sentinels.length;
    observed.valid.contentFree = true;
    return { sentinelsChecked: sentinels.length, contentFree: true };
  });
});

// ---------------------------------------------------------------------------
// 3. Benign one-slash names and mid-string metadata stay 200 after re-seal
// ---------------------------------------------------------------------------

test('benign @w460/main, acme/main and mid-string metadata stay 200 after a graph digest re-seal', async () => {
  const benignCases = [];
  for (const name of ['@w460/main', 'acme/main', 'W476 Ordinary Project Name']) {
    benignCases.push(await evaluate('benign', `project.name = ${name} stays 200 after re-seal`, async () => {
      const bundle = cloneJson(loadBundle());
      findProjectNode(bundle).name = name;
      const digest = resealGraph(bundle);
      assert.equal(bundle.graph.digest, digestProjectDependencyGraph(bundle.graph));
      const { handler } = makeHarness({ readProjectGraph: async () => bundle });
      const response = await handler(getRequest());
      assert.equal(response.status, 200);
      assert.equal(findProjectNode({ graph: response.body.graph }).name, name);
      assert.equal(response.body.graph.digest, digestProjectDependencyGraph(response.body.graph));
      return { name, status: 200, digestResealed: true, digestChanged: digest.after !== digest.before };
    }));
  }

  benignCases.push(await evaluate('benign', 'metadata value "acme/main package @w460/main" and repository.name "acme/main" stay 200 after re-seal', async () => {
    const bundle = cloneJson(loadBundle());
    const project = findProjectNode(bundle);
    project.metadata = { ...project.metadata, note: 'acme/main package @w460/main' };
    project.metadata['@w460/main'] = 'acme/main';
    nodeOfKind(bundle, 'repository').name = 'acme/main';
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(findProjectNode({ graph: response.body.graph }).metadata.note, 'acme/main package @w460/main');
    assert.equal(nodeOfKind({ graph: response.body.graph }, 'repository').name, 'acme/main');
    return { status: 200, metadataNote: 'acme/main package @w460/main', repositoryName: 'acme/main' };
  }));

  benignCases.push(await evaluate('benign', 'mid-string-relative text "docs/workspace/plan" in metadata stays 200 after re-seal', async () => {
    // "docs/workspace/plan" has no leading slash and no boundary before the
    // inner "/workspace/"; the route contract keeps mid-string relative text.
    const bundle = cloneJson(loadBundle());
    const project = findProjectNode(bundle);
    project.metadata = { ...project.metadata, relative: 'docs/workspace/plan', words: 'acme/main package @w460/main' };
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(findProjectNode({ graph: response.body.graph }).metadata.relative, 'docs/workspace/plan');
    return { status: 200, relative: 'docs/workspace/plan' };
  }));

  observed.benign = { count: benignCases.length, cases: benignCases };
});

// ---------------------------------------------------------------------------
// 4. Root values in node names, metadata key/value and testCommands
// ---------------------------------------------------------------------------

test('root values in node names (project/workspace/repository/package) -> 500 unsafe_response, value absent, digest re-sealed', async () => {
  for (const root of ROOTS) {
    for (const kind of ['project', 'workspace', 'repository', 'shared_package', 'api_spec', 'manifest']) {
      await evaluate('roots', `${root} as ${kind}.name -> 500 unsafe_response`, async () => {
        const bundle = cloneJson(loadBundle());
        const target = kind === 'shared_package'
          ? bundle.graph.nodes.find((node) => node.kind === 'shared_package' && node.name === '@w476/main')
          : nodeOfKind(bundle, kind);
        assert.ok(target, `${kind} node present`);
        target.name = root;
        const digest = resealGraph(bundle);
        assert.equal(bundle.graph.digest, digestProjectDependencyGraph(bundle.graph));
        assert.notEqual(digest.after, digest.before, 'mutation must change the re-sealed graph digest');
        const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
        const response = await handler(getRequest());
        expectUnsafe(response, root, `${kind}.name=${root}`);
        assert.equal(calls.read.length, 1);
        return { kind, field: 'name', root, status: 500, code: response.body.code, valueAbsent: true, digestResealed: true };
      });
    }
  }
  observed.roots = {
    ...observed.roots,
    roots: [...ROOTS],
    nameKinds: ['project', 'workspace', 'repository', 'shared_package', 'api_spec', 'manifest'],
    nameCases: ROOTS.length * 6,
    allNameCasesWithheld: true,
  };
});

test('root values as metadata keys, metadata values and testCommands on every node kind -> 500 unsafe_response, value absent', async () => {
  for (const root of ROOTS) {
    for (const kind of ['project', 'workspace', 'repository', 'api_spec', 'manifest', 'shared_package']) {
      for (const channel of ['metadataKey', 'metadataValue', 'testCommands']) {
        await evaluate('roots', `${root} as ${kind}.${channel} -> 500 unsafe_response`, async () => {
          const bundle = cloneJson(loadBundle());
          const targets = bundle.graph.nodes.filter((node) => node.kind === kind);
          assert.ok(targets.length > 0, `${kind} node present`);
          for (const target of targets) {
            if (channel === 'metadataKey') target.metadata = { ...target.metadata, [root]: 'harmless' };
            else if (channel === 'metadataValue') target.metadata = { ...target.metadata, probe: root };
            else target.testCommands = [root];
          }
          const digest = resealGraph(bundle);
          assert.equal(bundle.graph.digest, digestProjectDependencyGraph(bundle.graph));
          assert.notEqual(digest.after, digest.before, 'mutation must change the re-sealed graph digest');
          const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
          const response = await handler(getRequest());
          expectUnsafe(response, root, `${kind}.${channel}=${root}`);
          assert.equal(calls.read.length, 1);
          return {
            kind, channel, root, status: 500, code: response.body.code, valueAbsent: true, digestResealed: true,
          };
        });
      }
    }
  }
  observed.roots = {
    ...observed.roots,
    metadataTestCommandsKinds: ['project', 'workspace', 'repository', 'api_spec', 'manifest', 'shared_package'],
    metadataTestCommandsChannels: ['metadataKey', 'metadataValue', 'testCommands'],
    metadataTestCommandsCases: ROOTS.length * 6 * 3,
    allMetadataTestCommandsCasesWithheld: true,
  };
});

// ---------------------------------------------------------------------------
// 5. Persisted projects.name = /workspace through the real adapter / SQLite
// ---------------------------------------------------------------------------

test('persisted projects.name = /workspace through the real adapter and a copied temp SQLite DB -> 500 unsafe_response, not echoed, DB unchanged', async () => {
  const { dir: copyDir, dbPath } = copyBaseDb('shall-w476-persisted-root-name-');
  const writer = new DatabaseSync(dbPath);
  try {
    writer.prepare('UPDATE projects SET name = ? WHERE id = ?').run('/workspace', PROJECT_MAIN);
  } finally {
    writer.close();
  }
  // Precondition: the adapter alone yields a valid bundle carrying the root name.
  const direct = loadBundle(dbPath);
  assert.equal(resealGraph(cloneJson(direct)).after, direct.graph.digest);
  assert.equal(findProjectNode(direct).name, '/workspace');

  const beforeDir = dirSnapshot(copyDir);
  const beforeDb = dbSnapshot(dbPath);
  assert.equal(beforeDb.projectName, '/workspace');
  await evaluate('persisted', 'real adapter read -> handler returns fixed 500 unsafe_response, value absent, DB bytes/rows/dir unchanged', async () => {
    const { handler, calls } = makeHarness({
      readProjectGraph: () => loadBundle(dbPath),
    });
    const response = await handler(getRequest());
    expectUnsafe(response, '/workspace', 'persisted projects.name=/workspace');
    assert.equal(calls.read.length, 1);
    assert.equal(calls.now.length, 1);
    const afterDb = dbSnapshot(dbPath);
    const afterDir = dirSnapshot(copyDir);
    assert.equal(afterDb.projectName, '/workspace', 'the stored row is not rewritten or deleted');
    assert.deepEqual(afterDb.counts, beforeDb.counts);
    assert.equal(afterDb.bytes, beforeDb.bytes, 'a withheld read must not change database bytes');
    assert.deepEqual(afterDir, beforeDir, 'a withheld read must not add/remove files in the DB directory');
    observed.persisted = {
      status: 500,
      code: response.body.code,
      valueAbsent: true,
      adapterNodeNameBeforeHandler: '/workspace',
      dbBytesUnchanged: true,
      dbRowsUnchanged: true,
      directoryUnchanged: true,
    };
    return observed.persisted;
  });
});

// ---------------------------------------------------------------------------
// 6. All prior w460 F4 forms still reject after re-seal
// ---------------------------------------------------------------------------

test('all 17 prior w460 F4 path/URI/token forms still reject -> 500 unsafe_response and are not echoed', async () => {
  for (const [label, value] of PRIOR_F4_FORMS) {
    await evaluate('f4', `prior F4 form ${label} still 500 unsafe_response after re-seal`, async () => {
      const bundle = cloneJson(loadBundle());
      findProjectNode(bundle).name = value;
      const digest = resealGraph(bundle);
      assert.equal(bundle.graph.digest, digestProjectDependencyGraph(bundle.graph));
      assert.notEqual(digest.after, digest.before, 'mutation must change the re-sealed graph digest');
      const { handler } = makeHarness({ readProjectGraph: async () => bundle });
      const response = await handler(getRequest());
      expectUnsafe(response, value, label);
      return { label, status: 500, code: response.body.code, valueAbsent: true, digestResealed: true };
    });
  }
  observed.f4 = { forms: PRIOR_F4_FORMS.map(([label]) => label), count: PRIOR_F4_FORMS.length };
});

// ---------------------------------------------------------------------------
// 7. Digest re-seal negative controls and provenance notes
// ---------------------------------------------------------------------------

test('digest re-seal controls: stale digest -> invalid_reader_result; re-sealed graph safety net; re-sealed provenance note path is also withheld', async () => {
  await evaluate('digest', 'tampered /workspace project.name WITHOUT re-seal -> fixed 500 invalid_reader_result (not unsafe_response)', async () => {
    const bundle = cloneJson(loadBundle());
    const originalDigest = bundle.graph.digest;
    findProjectNode(bundle).name = '/workspace';
    assert.notEqual(digestProjectDependencyGraph(bundle.graph), originalDigest);
    assert.equal(bundle.graph.digest, originalDigest);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 500);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error']);
    return { status: 500, code: response.body.code, digestResealed: false };
  });

  await evaluate('digest', 'same /workspace tamper WITH re-seal -> fixed 500 unsafe_response (safety net, not digest)', async () => {
    const bundle = cloneJson(loadBundle());
    const originalDigest = bundle.graph.digest;
    findProjectNode(bundle).name = '/workspace';
    const digest = resealGraph(bundle);
    assert.notEqual(digest.after, originalDigest);
    assert.equal(digest.after, digestProjectDependencyGraph(bundle.graph));
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    expectUnsafe(response, '/workspace', 're-sealed /workspace project name');
    return { status: 500, code: response.body.code, digestResealed: true, digestChanged: true };
  });

  await evaluate('digest', 'safe project.name "W476 Re-sealed Safe Name" WITH re-seal stays 200 and digest recomputes', async () => {
    const bundle = cloneJson(loadBundle());
    const originalDigest = bundle.graph.digest;
    findProjectNode(bundle).name = 'W476 Re-sealed Safe Name';
    const digest = resealGraph(bundle);
    assert.notEqual(digest.after, originalDigest);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(findProjectNode({ graph: response.body.graph }).name, 'W476 Re-sealed Safe Name');
    assert.equal(response.body.graph.digest, digestProjectDependencyGraph(response.body.graph));
    return { status: 200, digestChanged: true };
  });

  await evaluate('digest', 're-sealed provenance note value beginning "/" -> 500 unsafe_response (provenance scanned too)', async () => {
    const bundle = cloneJson(loadBundle());
    bundle.provenance.notes = ['/workspace'];
    const provenance = resealProvenance(bundle);
    assert.notEqual(provenance.after, provenance.before);
    assert.equal(provenance.after, digestProjectGraphProvenance(bundle.provenance));
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    expectUnsafe(response, '/workspace', 're-sealed provenance note /workspace');
    return { status: 500, code: response.body.code, provenanceResealed: true };
  });

  await evaluate('digest', 're-sealed safe provenance note stays 200 (unkeyed digest limit control)', async () => {
    const bundle = cloneJson(loadBundle());
    bundle.provenance.notes = ['W476 re-sealed safe provenance note'];
    const provenance = resealProvenance(bundle);
    assert.notEqual(provenance.after, provenance.before);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.provenance.notes, ['W476 re-sealed safe provenance note']);
    return { status: 200, provenanceResealed: true };
  });

  observed.digest = {
    unsafeGraphResealedProbesAllPassed: true,
    staleDigestStillInvalidReaderResult: true,
    safeResealedControlStays200: true,
    provenanceNotePathWithheld: true,
    provenanceNoteSafeStays200: true,
    note: 'graph.digest and provenanceDigest are unkeyed SHA-256; both were recomputed for negative probes so rejection comes from the content safety net, not a stale digest.',
  };
});

// ---------------------------------------------------------------------------
// 8. Auth / method / authorization gates and zero clock reads
// ---------------------------------------------------------------------------

test('valid 200/auth/401/404/405/403/400 gates unchanged; zero clock/read on every non-200 path', async () => {
  await evaluate('gates', 'no auth -> 401 authRequired with zero authorize/clock/read', async () => {
    const { handler, calls } = makeHarness();
    const response = await handler({ method: PROJECT_GRAPH_ROUTE_METHOD, projectId: PROJECT_MAIN });
    assert.equal(response.status, 401);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assert.deepEqual(calls.order, []);
    return { status: 401, code: response.body.code, clockCalls: 0, readCalls: 0 };
  });

  await evaluate('gates', 'malformed/revoked/mismatched auth -> 401 authInvalid with zero authorize/clock/read', async () => {
    const cases = [];
    for (const [label, authContext] of [
      ['missing principal', { kind: 'session', principal: {} }],
      ['wrong kind', { kind: 'cookie', principal: {}, session: {} }],
      ['revoked session', (() => {
        const copy = cloneJson(MEMBER_CONTEXT);
        copy.session.revokedAt = RECENT;
        return copy;
      })()],
      ['account mismatch', (() => {
        const copy = cloneJson(MEMBER_CONTEXT);
        copy.session.accountId = 'acct-w476-other';
        copy.session.id = 'session-acct-w476-other';
        return copy;
      })()],
    ]) {
      const { handler, calls } = makeHarness();
      const response = await handler(getRequest({ authContext }));
      assert.equal(response.status, 401, label);
      assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, label);
      assert.deepEqual(calls.order, [], `${label}: no authorize/clock/read`);
      cases.push({ label, status: 401 });
    }
    return { cases };
  });

  await evaluate('gates', 'invalid projectId -> 400 invalidProjectId with zero authorize/clock/read', async () => {
    for (const projectId of ['a/b', '../x', 'a\\b', '.', '..', ' padded ', '', 'x'.repeat(161)]) {
      const { handler, calls } = makeHarness();
      const response = await handler(getRequest({ projectId }));
      assert.equal(response.status, 400, JSON.stringify(projectId));
      assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId);
      assert.deepEqual(calls.order, []);
    }
    return { status: 400, code: PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId, clockCalls: 0 };
  });

  await evaluate('gates', 'denied non-member -> 404 notFound; authorize called once, zero clock/read', async () => {
    const other = cloneJson(MEMBER_CONTEXT);
    other.principal.accountId = 'acct-w476-other';
    other.principal.userId = 'user-w476-other';
    other.session.accountId = 'acct-w476-other';
    other.session.id = 'session-acct-w476-other';
    const { handler, calls } = makeHarness();
    const response = await handler(getRequest({ authContext: other }));
    assert.equal(response.status, 404);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.now.length, 0);
    assert.equal(calls.read.length, 0);
    return { status: 404, code: response.body.code, clockCalls: 0, readCalls: 0 };
  });

  await evaluate('gates', 'explicit 403 forbidden decision -> 403 forbidden with zero clock/read', async () => {
    const { handler, calls } = makeHarness({
      authorizeProject: () => ({ allowed: false, status: 403, code: 'authz/forbidden' }),
    });
    const response = await handler(getRequest());
    assert.equal(response.status, 403);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.now.length, 0);
    assert.equal(calls.read.length, 0);
    return { status: 403, code: response.body.code, clockCalls: 0, readCalls: 0 };
  });

  await evaluate('gates', 'POST/HEAD/PUT/DELETE -> 405 methodNotAllowed Allow: GET with zero authorize/clock/read', async () => {
    for (const method of ['POST', 'HEAD', 'PUT', 'DELETE', 'PATCH']) {
      const { handler, calls } = makeHarness();
      const response = await handler(getRequest({ method }));
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.allow, 'GET', method);
      assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed, method);
      assert.deepEqual(calls.order, [], `${method}: no authorize/clock/read`);
    }
    const { handler: anon, calls: anonCalls } = makeHarness();
    const anonPost = await anon({ method: 'POST', projectId: PROJECT_MAIN });
    assert.equal(anonPost.status, 401, '401 still precedes 405');
    assert.deepEqual(anonCalls.order, []);
    return { statuses: { POST: 405, HEAD: 405, PUT: 405, DELETE: 405, PATCH: 405 }, anonPost: 401, allow: 'GET' };
  });

  await evaluate('gates', 'valid GET after the gate checks still 200 with exactly one authorize/clock/read', async () => {
    const { handler, calls } = makeHarness();
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.deepEqual(calls.order, ['authorize', 'expectedScope', 'now', 'read']);
    assert.equal(calls.now.length, 1);
    assert.equal(calls.read.length, 1);
    return { status: 200, clockCalls: 1, readCalls: 1 };
  });

  observed.gates = {
    non200ClockCalls: 0,
    non200ReadCalls: 0,
    validClockCalls: 1,
    statuses: { valid: 200, missingAuth: 401, invalidAuth: 401, forbidden: 403, notFound: 404, method: 405, badId: 400 },
    methodAllowHeader: 'GET',
    authCheckedBeforeMethod: true,
  };
});

// ---------------------------------------------------------------------------
// 9. Final bookkeeping, source re-check, opt-in evidence JSON
// ---------------------------------------------------------------------------

test('final: all recorded evaluations passed, source unchanged, write opt-in evidence JSON', async () => {
  const failed = evaluations.filter((entry) => !entry.ok);

  // Re-check source digests after every validation read happened.
  const routeDigestAfter = sha256(readFileSync(ROUTE_SOURCE_PATH));
  const adapterDigestAfter = sha256(readFileSync(ADAPTER_SOURCE_PATH));
  const coreDigestAfter = sha256(readFileSync(CORE_SOURCE_PATH));
  assert.equal(routeDigestAfter, BASE_SOURCE_DIGESTS['apps/local-runtime/src/projectGraphRoute.js']);
  assert.equal(adapterDigestAfter, BASE_SOURCE_DIGESTS['apps/local-runtime/src/projectGraphAdapter.js']);
  assert.equal(coreDigestAfter, BASE_SOURCE_DIGESTS['packages/shall-product/src/projectDependencyGraph.js']);

  const environment = { node: process.version, platform: process.platform, arch: process.arch };
  const findings = [
    {
      id: 'w460-R1',
      source: 'w460',
      severity: 'low',
      status: 'FIXED_CONFIRMED_INDEPENDENTLY',
      title: 'Bare single-segment well-known POSIX root names were echoed as a node name (fixed by SW-470/P1-08, independently confirmed)',
      observation: 'At base 84a4d5d8 (merge of the SW-470 fix e2fc5c4c) the route rejects "/", "/workspace", "/Users", "/tmp", "/etc" and "/workspace/x" wherever a response string value or object key begins with "/": project/workspace/repository/shared_package names, metadata keys and values, and testCommands entries on every node kind all return the fixed 500 project_graph_route/unsafe_response with the value absent. A persisted projects.name = "/workspace" read through the real adapter and a copied temp SQLite DB also returns the fixed 500, is not echoed and leaves DB bytes, rows and the directory listing unchanged. All 17 prior w460 F4 forms still reject. Benign "@w460/main", "acme/main" and mid-string metadata remain 200 after re-seal. Static source digests match base.',
      evidence: { roots: observed.roots, persisted: observed.persisted, f4: observed.f4, benign: observed.benign },
      impact: 'The Low residual W460-R1 is closed at this base. No new finding was identified in the tested scope.',
      recommendation: 'Keep the leading-slash rejection and the bare-root probes; re-run this validation if the safety net or response DTO shape changes.',
    },
  ];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v71-p108-project-graph-route-root-names-validation-2026-12-23',
    kind: 'v71-p108-project-graph-route-root-names-validation',
    workstream: 'V7.1 P1-08 — independent validation of the SW-470 project graph route bare-root safety-net fix (w460-R1)',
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
      tempDirPrefix: 'shall-w476-project-graph-route-root-names-validation-',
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
      ? 'SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-root-names-validation-2026-12-23.json node --test apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js'
      : 'node --test apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js',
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
      verdict: failed.length === 0 ? 'W460_R1_FIX_CONFIRMED_INDEPENDENTLY' : 'FAIL',
      note: 'Independent validation evidence only; NOT a certification, release approval or routing-readiness claim. No source was edited; the route remains unwired. All probes re-sealed the relevant unkeyed digest(s) so rejections come from the content safety net; no new finding was identified.',
    },
    limits: [
      'Validation only: the three NEW w476 files are the only additions; source/adapter/core SHA-256 digests match base 84a4d5d8 and were re-checked after the focused run. The route module is still imported by no runtime source (asserted) and app.js/index.js do not mention it.',
      'Synthetic fixtures only: fresh temp SQLite files with all 70 real shall-store migrations and synthetic tenant/org/workspace/project/repository rows plus synthetic server-side observations; no real owner DB, account, IdP, cookie, network or credential was touched. Temp dirs are removed in after().',
      'Auth is a fake verified-session context plus a fake authorizeProject decision shaped like PrincipalAuthorizationService.check(); central auth-gate wiring, real membership rows and an HTTP transport are not exercised (framework-free handler only).',
      'The route remains UNWIRED: no live HTTP/central auth gate/session IdP test; valid 200/405/auth gates are for the handler call contract.',
      'Response safety net only: the persisted SQLite row may still contain a leading-slash name (asserted: projects.name stays "/workspace" after the withheld read); it is simply never returned. Leading-slash strings are conservatively withheld by design, including any legitimate-looking absolute-path metadata.',
      'The fixed route.path (/api/v1/v7/projects/:projectId/graph) is the one excluded trusted leading-slash value; every other scanned response string value/object key is subject to the leading-slash rule. New trusted leading-slash fields would be withheld unless intentionally excluded in the same way.',
      'graph.digest and provenanceDigest are unkeyed SHA-256: they detect changed content, not a reader that recomputes both. Negative probes re-seal the relevant digest(s) so rejection is the content safety net; a re-sealed safe provenance note stays 200 (documented unkeyed-digest limit). The strict semantic validator is the primary guard; this is not request-reachable input in the tested handler contract.',
      'Mid-string-relative text such as "docs/workspace/plan" is treated as safe because it neither starts with "/" nor has a path boundary before the inner "/workspace/"; this is the documented boundary semantics, not an absolute-path claim.',
      'Full local-runtime/repo-wide suite and secret-scan results are recorded in externalVerification (attached after the focused evidence run) and in the workstream doc; pre-existing/environment failures are reported, not fixed or suppressed. Evidence JSON is written only when SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE is set.',
    ],
    externalVerification: null,
  };

  assert.deepEqual(
    failed.map((entry) => `${entry.group}: ${entry.name} — ${entry.error}`),
    [],
    'all recorded evaluations must pass',
  );
  assert.equal(evidence.result.ok, true);
  assert.equal(evidence.result.verdict, 'W460_R1_FIX_CONFIRMED_INDEPENDENTLY');
  assert.ok(evaluations.length >= 60, `expected at least 60 recorded evaluations, got ${evaluations.length}`);
  for (const [group, value] of Object.entries(observed)) {
    assert.ok(value && Object.keys(value).length > 0, `observed.${group} must be populated`);
  }
  assert.equal(findings.filter((entry) => entry.status === 'OPEN_RESIDUAL').length, 0);
  assert.equal(findings.filter((entry) => entry.status === 'FIXED_CONFIRMED_INDEPENDENTLY').length, 1);

  if (EVIDENCE_PATH) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }
});

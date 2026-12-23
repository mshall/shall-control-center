// V7.1 P1-08 / SW-470 — regression tests for the w460-R1 Low finding:
// single-segment well-known POSIX root names were echoed by the project graph
// route safety net because the known-root pattern required a trailing slash
// and the generic POSIX pattern required two or more segments.
//
// The fix rejects every response string/value/key that begins with "/"
// (covering "/", "/workspace", "/Users", "/tmp", "/etc" and any other absolute
// POSIX path) and closes the known-root pattern at an end-of-string boundary.
// Mid-string one-slash values such as "@w460/main" and "acme/main" stay 200;
// the URI policy (https URIs are still withheld) is unchanged.
//
// Real temp SQLite (67 real shall-store migrations, synthetic rows), the real
// projectGraphAdapter and the framework-free projectGraphRoute handler. Fake
// verified-session authContext and fake authorizeProject decision. No live
// server, network, owner database, real account or real credential.
//
// Run: node --test apps/local-runtime/test/v7-p108-project-graph-route-root-names.test.js

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdtempSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { digestProjectDependencyGraph } from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  buildProjectGraphFromSqlite,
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

const TENANT = 'tenant-w470';
const ORG = 'org-w470';
const WS_MAIN = 'ws-w470-main';
const PROJECT_MAIN = 'p-w470-main';
const REPO_MAIN = 'repo-w470-main';
const MAIN_PROJECT_NAME = 'W470 Root Probe Project';

// Credential-shaped fixture values are assembled at runtime so the repository
// secret scanner never sees a literal token.
const RAW_TOKEN = ['ghp', 'W470SyntheticTokenABCDEFGH1234567890'].join('_');
const NPM_TOKEN = ['npm', 'W470SyntheticTokenABCDEFGH1234567890'].join('_');
const XOXB_TOKEN = ['xoxb', '470000000000-W470SyntheticToken'].join('-');
const AWS_KEY = ['AKIA', 'W470ABCDEFGHIJKL'].join('');
const STRIPE_KEY = ['sk_live', 'W470SyntheticStripeKey1234'].join('_');

const MEMBER_ACCOUNT = 'acct-w470-member';
const MEMBER_USER = 'user-w470-member';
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
      name: '@w470/main',
      version: '1.2.0',
      dependencies: { '@w470/helper': '^1.0.0' },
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
]);

const tempDirs = [];
let base;

function createFixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w470-project-graph-route-root-names-'));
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
  const writer = new DatabaseSync(dbPath);
  try {
    writer.exec('PRAGMA foreign_keys = ON');
    writer.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w470', 'W470 Tenant');
    writer.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W470 Org');
    writer.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)')
      .run(WS_MAIN, ORG, 'W470 Main Workspace');
    writer.prepare(
      'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(PROJECT_MAIN, WS_MAIN, MAIN_PROJECT_NAME, 'Main Product', 'W470_MAIN_DESCRIPTION_SENTINEL',
      'w470-main.invalid', 'existing', 'https://example.invalid/acme/main.git',
      '/tmp/W470_MAIN_REPO_PATH_SENTINEL');
    writer.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(REPO_MAIN, PROJECT_MAIN, 'github', 'acme', 'main', 'https://example.invalid/acme/main.git',
      'main', '/tmp/W470_MAIN_REPO_LOCAL_PATH_SENTINEL');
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
  const calls = { authorize: 0, read: 0, now: 0 };
  const handler = createProjectGraphRouteHandler({
    authorizeProject: async (...args) => {
      calls.authorize += 1;
      return (overrides.authorizeProject ?? defaultAuthorize)(...args);
    },
    readProjectGraph: async (...args) => {
      calls.read += 1;
      return (overrides.readProjectGraph ?? (() => loadBundle()))(...args);
    },
    now: () => {
      calls.now += 1;
      return NOW;
    },
    expectedProjectScope: () => EXPECTED_SCOPE,
  });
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

function expectUnsafe(response, label) {
  assert.equal(response.status, 500, label);
  assert.deepEqual(response.body, {
    error: 'project graph response withheld: unsafe content detected',
    code: PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse,
  }, label);
  assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
}

function dbBytes(dbPath) {
  return sha256(readFileSync(dbPath));
}

before(() => {
  base = createFixtureDb();
});

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Preserved valid behavior
// ---------------------------------------------------------------------------

test('valid baseline stays 200: normal names, @w470/main one-slash package value, digest and read-only bytes unchanged', async () => {
  assert.equal(base.applied.length, 67);
  const beforeBytes = dbBytes(base.dbPath);
  const { handler, calls } = makeHarness();
  const response = await handler(getRequest());
  const afterBytes = dbBytes(base.dbPath);

  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.body.projectId, PROJECT_MAIN);
  assert.deepEqual(response.body.route, { method: 'GET', path: PROJECT_GRAPH_ROUTE_PATH });
  assert.equal(response.body.graph.digest, digestProjectDependencyGraph(response.body.graph));
  assert.equal(findProjectNode({ graph: response.body.graph }).name, MAIN_PROJECT_NAME);
  assert.ok(response.body.graph.nodes.some((node) => node.name === '@w470/main'),
    'a scoped package name containing one slash is still accepted');
  assert.ok(response.body.graph.nodes.some((node) => node.name === 'W470 Main Workspace'));
  assert.equal(calls.authorize, 1);
  assert.equal(calls.now, 1);
  assert.equal(calls.read, 1);
  assert.equal(afterBytes, beforeBytes, 'a 200 read must not change the database bytes');
});

test('valid one-slash names @w460/main and acme/main and ordinary names stay 200 after re-seal', async () => {
  for (const name of ['@w460/main', 'acme/main', 'W470 Ordinary Project Name']) {
    const bundle = cloneJson(loadBundle());
    findProjectNode(bundle).name = name;
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 200, name);
    assert.equal(findProjectNode({ graph: response.body.graph }).name, name);
    assert.equal(response.body.graph.digest, digestProjectDependencyGraph(response.body.graph));
  }
});

test('benign mid-string slash metadata and one-slash repository labels stay 200 after re-seal', async () => {
  const bundle = cloneJson(loadBundle());
  const project = findProjectNode(bundle);
  project.metadata = { ...project.metadata, note: 'acme/main package @w460/main' };
  bundle.graph.nodes.find((node) => node.kind === 'repository').name = 'acme/main';
  resealGraph(bundle);
  const { handler } = makeHarness({ readProjectGraph: async () => bundle });
  const response = await handler(getRequest());
  assert.equal(response.status, 200);
  assert.equal(findProjectNode({ graph: response.body.graph }).metadata.note, 'acme/main package @w460/main');
  assert.equal(response.body.graph.nodes.find((node) => node.kind === 'repository').name, 'acme/main');
});

// ---------------------------------------------------------------------------
// 2. w460-R1: bare single-segment well-known POSIX roots are withheld
// ---------------------------------------------------------------------------

test('w460-R1 fixed: bare /workspace, /Users, /tmp, /etc and / as a project or workspace name -> 500 unsafe_response, not echoed', async () => {
  const roots = ['/workspace', '/Users', '/tmp', '/etc', '/'];
  const valid = loadBundle();
  for (const root of roots) {
    for (const [field, mutate] of [
      ['project.name', (bundle) => { findProjectNode(bundle).name = root; }],
      ['workspace.name', (bundle) => {
        bundle.graph.nodes.find((node) => node.kind === 'workspace').name = root;
      }],
      ['repository.name', (bundle) => {
        bundle.graph.nodes.find((node) => node.kind === 'repository').name = root;
      }],
    ]) {
      const bundle = cloneJson(valid);
      mutate(bundle);
      resealGraph(bundle);
      const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
      const response = await handler(getRequest());
      expectUnsafe(response, `${field}=${root}`);
      if (root !== '/') {
        assert.equal(JSON.stringify(response.body).includes(root), false, `${field}=${root} must not echo`);
      }
      assert.equal(calls.read, 1, `${field}=${root}`);
    }
  }
});

test('w460-R1 fixed: string values and metadata keys/values beginning with "/" are withheld (not just node names)', async () => {
  const valid = loadBundle();
  for (const [label, mutate] of [
    ['metadata value /workspace', (bundle) => {
      findProjectNode(bundle).metadata = { ...findProjectNode(bundle).metadata, probe: '/workspace' };
    }],
    ['metadata value /', (bundle) => {
      findProjectNode(bundle).metadata = { ...findProjectNode(bundle).metadata, probe: '/' };
    }],
    ['metadata key /etc', (bundle) => {
      findProjectNode(bundle).metadata = { ...findProjectNode(bundle).metadata, '/etc': 'harmless' };
    }],
    ['testCommands entry /tmp/x', (bundle) => {
      findProjectNode(bundle).testCommands = ['/tmp/x'];
    }],
  ]) {
    const bundle = cloneJson(valid);
    mutate(bundle);
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    expectUnsafe(response, label);
  }
});

// ---------------------------------------------------------------------------
// 3. Any leading-slash absolute POSIX path, including /workspace/x, still withheld
// ---------------------------------------------------------------------------

test('leading-slash absolute POSIX paths (/workspace/x and other single-segment forms) -> 500 unsafe_response', async () => {
  const formValues = [
    '/workspace/x',
    '/workspace/',
    '/Users/x/y',
    '/home/w470/x',
    '/a',
    '/single-segment',
    '/@scope/pkg',
    '/-dash',
  ];
  const valid = loadBundle();
  for (const value of formValues) {
    const bundle = cloneJson(valid);
    findProjectNode(bundle).name = value;
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    expectUnsafe(response, value);
    assert.equal(JSON.stringify(response.body).includes(value), false, value);
  }
});

// ---------------------------------------------------------------------------
// 4. Earlier F4 probes remain withheld (URI/https policy unchanged)
// ---------------------------------------------------------------------------

test('all earlier w460 F4 path/URI/token probes still return 500 unsafe_response and are not echoed', async () => {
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
  const valid = loadBundle();
  for (const [label, value] of forms) {
    const bundle = cloneJson(valid);
    findProjectNode(bundle).name = value;
    resealGraph(bundle);
    const { handler } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    expectUnsafe(response, label);
    assert.equal(JSON.stringify(response.body).includes(value), false, `${label} must not echo`);
  }
});

// ---------------------------------------------------------------------------
// 5. Valid 200 / 405 / auth gates unchanged
// ---------------------------------------------------------------------------

test('405 and auth gates unchanged: no auth 401, malformed auth 401, denied 404, POST 405 Allow: GET with no clock/read', async () => {
  const { handler } = makeHarness();

  const noAuth = await handler({ method: PROJECT_GRAPH_ROUTE_METHOD, projectId: PROJECT_MAIN });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);

  const badAuth = await handler({ ...getRequest(), authContext: { kind: 'session', principal: {} } });
  assert.equal(badAuth.status, 401);
  assert.equal(badAuth.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid);

  const otherAuthContext = cloneJson(MEMBER_CONTEXT);
  otherAuthContext.principal.accountId = 'acct-w470-other';
  otherAuthContext.session.accountId = 'acct-w470-other';
  otherAuthContext.session.id = 'session-acct-w470-other';
  const denied = await handler({ ...getRequest(), authContext: otherAuthContext });
  assert.equal(denied.status, 404);
  assert.equal(denied.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);

  const postHarness = makeHarness();
  const post = await postHarness.handler(getRequest({ method: 'POST' }));
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET');
  assert.equal(post.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
  assert.equal(postHarness.calls.authorize, 0);
  assert.equal(postHarness.calls.now, 0);
  assert.equal(postHarness.calls.read, 0);

  // same 405 gate with no auth still answers 401 first
  const postNoAuth = await handler({ method: 'POST', projectId: PROJECT_MAIN });
  assert.equal(postNoAuth.status, 401);

  const okHarness = makeHarness();
  const ok = await okHarness.handler(getRequest());
  assert.equal(ok.status, 200);
  assert.equal(okHarness.calls.read, 1);
});

// ---------------------------------------------------------------------------
// 6. End-to-end through the real adapter: persisted bare root project name
// ---------------------------------------------------------------------------

test('persisted projects.name = /workspace through the real adapter -> 500 unsafe_response, not echoed, DB unchanged', async () => {
  const { dbPath } = copyBaseDb('shall-w470-root-path-');
  const writer = new DatabaseSync(dbPath);
  try {
    writer.prepare('UPDATE projects SET name = ? WHERE id = ?').run('/workspace', PROJECT_MAIN);
  } finally {
    writer.close();
  }
  const beforeBytes = dbBytes(dbPath);
  const { handler } = makeHarness({
    readProjectGraph: () => buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [PROJECT_MAIN] }, OBSERVATIONS, { now: NOW_ISO },
    ),
  });
  const response = await handler(getRequest());
  expectUnsafe(response, 'persisted /workspace name');
  assert.equal(JSON.stringify(response.body).includes('/workspace'), false);
  assert.equal(dbBytes(dbPath), beforeBytes, 'a withheld read must not write');
});

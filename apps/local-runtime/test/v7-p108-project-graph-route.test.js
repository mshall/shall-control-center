// V7.1 P1-08 / SW-433 — project graph GET route handler tests.
//
// The graph is built from a REAL temp SQLite database created by the real 67
// migrations (synthetic tenant/organization/workspace/project/repository rows)
// and synthetic server-side package.json / contract observations. Auth is a
// fake verified-session context plus a fake authorizeProject decision, mirroring
// the shape app.js's central auth gate and PrincipalAuthorizationService.check()
// provide. No app.js edit, HTTP server, real repository, network, owner data or
// real secret is touched.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { migrate } from '../../../packages/shall-store/src/migrate.js';
import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  PROJECT_DEPENDENCY_GRAPH_VERSION,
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
  PROJECT_GRAPH_ROUTE_METHOD,
  PROJECT_GRAPH_ROUTE_PATH,
  PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA,
  PROJECT_GRAPH_ROUTE_SCHEMA,
  PROJECT_GRAPH_ROUTE_VERSION,
  createProjectGraphRouteHandler,
  registerProjectGraphRoute,
} from '../src/projectGraphRoute.js';

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const TENANT = 'tenant-w433';
const ORG = 'org-w433';
const WS_MAIN = 'ws-w433-main';
const WS_OTHER = 'ws-w433-other';
const WS_HIDDEN = 'ws-w433-hidden';
const PROJECT_MAIN = 'p-w433-main';
const PROJECT_OTHER = 'p-w433-other';
const PROJECT_HIDDEN = 'p-w433-hidden';
const REPO_MAIN = 'repo-w433-main';
const REPO_OTHER = 'repo-w433-other';
const REPO_HIDDEN = 'repo-w433-hidden';

// Synthetic, assembled so the repository secret scanner does not flag the
// fixture literal; the adapter/safety-net redaction patterns still see it.
const RAW_TOKEN = ['ghp', 'w433SyntheticTokenABCDEFGH1234567890'].join('_');
const PROJECT_MAIN_NAME = `Main API ${RAW_TOKEN}`;
const CONTRACT_NAME = `Orders API ${RAW_TOKEN}`;
const PROJECT_DESCRIPTION_SENTINEL = 'W433_PROJECT_DESCRIPTION_SENTINEL';
const PRODUCT_SENTINEL = 'W433_PRODUCT_NAME_SENTINEL';
const DOMAIN_SENTINEL = 'w433-domain-sentinel.invalid';
const PROJECT_PATH_SENTINEL = '/tmp/W433_PROJECT_REPO_PATH_SENTINEL';
const REPO_URL_SENTINEL = 'https://w433-user:w433-pass@example.invalid/acme/main.git';
const REPO_PATH_SENTINEL = '/tmp/W433_REPO_LOCAL_PATH_SENTINEL/main';
const SCRIPT_SENTINEL = 'W433_MANIFEST_SCRIPT_SENTINEL';
const OBSERVATION_SENTINEL = 'W433_OBSERVATION_SECRET_SENTINEL';
const HIDDEN_PROJECT_NAME = 'W433_HIDDEN_PROJECT_NAME_SENTINEL';
const HIDDEN_WORKSPACE_NAME = 'W433_HIDDEN_WORKSPACE_NAME_SENTINEL';
const OTHER_PROJECT_NAME = 'W433_OTHER_PROJECT_NAME_SENTINEL';
const MEMBER_DISPLAY_NAME = 'W433 PRIVATE DISPLAY NAME';
const MEMBER_EMAIL = 'w433-private-member@example.invalid';

const MEMBER_ACCOUNT = 'acct-w433-member';
const MEMBER_USER = 'user-w433-member';
const LIMITED_ACCOUNT = 'acct-w433-limited';
const LIMITED_USER = 'user-w433-limited';
const OUTSIDER_ACCOUNT = 'acct-w433-outsider';
const OUTSIDER_USER = 'user-w433-outsider';

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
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

const observations = Object.freeze([
  {
    projectId: PROJECT_MAIN,
    observedAt: RECENT,
    revision: REV_B,
    previousRevision: REV_A,
    packageJson: {
      name: '@acme/main',
      version: '1.2.0',
      dependencies: { '@acme/helper': '^1.0.0' },
      devDependencies: { '@acme/testing': '^1.0.0' },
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
      name: '@acme/other',
      version: '0.9.0',
      dependencies: { '@acme/main': '^1.0.0' },
    },
    contracts: [],
    consumes: [],
  },
  {
    projectId: PROJECT_HIDDEN,
    observedAt: RECENT,
    packageJson: {
      name: '@acme/hidden',
      version: '0.1.0',
      dependencies: { '@acme/main': '^1.0.0' },
    },
    contracts: [],
    consumes: [],
  },
]);

let dbDir;
let dbPath;

before(() => {
  dbDir = mkdtempSync(join(tmpdir(), 'shall-w433-project-graph-route-'));
  dbPath = join(dbDir, 'graph.db');
  const setup = new DatabaseSync(dbPath);
  try {
    setup.exec('PRAGMA journal_mode = WAL');
    migrate(setup);
    setup.exec('PRAGMA journal_mode = DELETE');
    setup.exec('PRAGMA foreign_keys = ON');
    setup.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w433', 'W433 Tenant');
    setup.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W433 Org');
    const insertWorkspace = setup.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)');
    insertWorkspace.run(WS_MAIN, ORG, 'W433 Main Workspace');
    insertWorkspace.run(WS_OTHER, ORG, OTHER_PROJECT_NAME);
    insertWorkspace.run(WS_HIDDEN, ORG, HIDDEN_WORKSPACE_NAME);
    const insertProject = setup.prepare(
      'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertProject.run(PROJECT_MAIN, WS_MAIN, PROJECT_MAIN_NAME, PRODUCT_SENTINEL, PROJECT_DESCRIPTION_SENTINEL, DOMAIN_SENTINEL, 'existing', REPO_URL_SENTINEL, PROJECT_PATH_SENTINEL);
    insertProject.run(PROJECT_OTHER, WS_OTHER, OTHER_PROJECT_NAME, 'Other Product', 'Other description', 'other.invalid', 'existing', 'https://example.invalid/acme/other.git', '/tmp/w433-other-path');
    insertProject.run(PROJECT_HIDDEN, WS_HIDDEN, HIDDEN_PROJECT_NAME, 'Hidden Product', 'Hidden description', 'hidden.invalid', 'existing', 'https://example.invalid/acme/hidden.git', '/tmp/w433-hidden-path');
    const insertRepo = setup.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertRepo.run(REPO_MAIN, PROJECT_MAIN, 'github', 'acme', 'main', REPO_URL_SENTINEL, 'main', REPO_PATH_SENTINEL);
    insertRepo.run(REPO_OTHER, PROJECT_OTHER, 'github', 'acme', 'other', 'https://example.invalid/acme/other.git', 'main', '/tmp/w433-other-repo');
    insertRepo.run(REPO_HIDDEN, PROJECT_HIDDEN, 'github', 'acme', 'hidden', 'https://example.invalid/acme/hidden.git', 'main', '/tmp/w433-hidden-repo');
  } finally {
    setup.close();
  }
});

after(() => {
  rmSync(dbDir, { recursive: true, force: true });
});

function loadBundle(projectId, nowIso = NOW_ISO) {
  return buildProjectGraphFromSqlite(
    dbPath,
    { authorizedProjectIds: [projectId] },
    observations,
    { now: nowIso },
  );
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * Fake DB-membership decision matching the PrincipalAuthorizationService.check
 * contract: member may read PROJECT_MAIN, a restricted role gets 403 there,
 * every other project is a foreign 404 for this principal.
 */
function defaultAuthorize(authContext, projectId) {
  const accountId = authContext?.principal?.accountId;
  if (projectId === PROJECT_MAIN && accountId === MEMBER_ACCOUNT) {
    return { allowed: true, type: 'project', id: projectId, action: 'read' };
  }
  if (projectId === PROJECT_MAIN && accountId === LIMITED_ACCOUNT) {
    return {
      allowed: false,
      status: 403,
      code: 'authz/forbidden',
      message: 'membership role does not permit read on this project',
    };
  }
  return {
    allowed: false,
    status: 404,
    code: 'authz/not-found',
    message: 'project not found for this principal',
  };
}

/** Harness wrapping the injected dependencies so argument delivery is observable. */
function makeHarness(overrides = {}) {
  const calls = { authorize: [], read: [], now: 0, nowArgs: [] };
  const authorize = overrides.authorizeProject ?? defaultAuthorize;
  const reader = overrides.readProjectGraph
    ?? ((projectId, opts) => loadBundle(projectId, opts?.now));
  const clock = overrides.now ?? (() => NOW);
  const handler = createProjectGraphRouteHandler({
    authorizeProject: async function (...args) {
      calls.authorize.push(args);
      return authorize(...args);
    },
    readProjectGraph: async function (...args) {
      calls.read.push(args);
      return reader(...args);
    },
    now: function (...args) {
      calls.now += 1;
      calls.nowArgs = args;
      return clock(...args);
    },
  });
  return { handler, calls };
}

function getRequest(overrides = {}) {
  return { method: PROJECT_GRAPH_ROUTE_METHOD, authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN, ...overrides };
}

// ---------------------------------------------------------------------------
// 1. Route contract / injections
// ---------------------------------------------------------------------------

test('exposes a frozen GET contract and requires all injected dependencies', () => {
  assert.equal(PROJECT_GRAPH_ROUTE_PATH, '/api/v1/v7/projects/:projectId/graph');
  assert.equal(PROJECT_GRAPH_ROUTE_METHOD, 'GET');
  assert.equal(PROJECT_GRAPH_ROUTE_SCHEMA, 'shall.projectGraphRoute.v1');
  assert.equal(PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA, 'shall.projectGraphRoute.response.v1');
  assert.equal(PROJECT_GRAPH_ROUTE_VERSION, 1);
  assert.ok(Object.isFrozen(PROJECT_GRAPH_ROUTE_ERROR_CODES));
  assert.ok(Object.isFrozen(PROJECT_GRAPH_ROUTE_LIMITATIONS));
  assert.ok(PROJECT_GRAPH_ROUTE_LIMITATIONS.length >= 8);
  assert.ok(PROJECT_GRAPH_ROUTE_LIMITATIONS.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 500));

  assert.throws(() => createProjectGraphRouteHandler(null), /dependencies must be an object/);
  assert.throws(() => createProjectGraphRouteHandler(), /authorizeProject must be a function/);
  assert.throws(() => createProjectGraphRouteHandler({}), /authorizeProject must be a function/);
  assert.throws(
    () => createProjectGraphRouteHandler({ authorizeProject() {} }),
    /readProjectGraph must be a function/,
  );
  assert.throws(
    () => createProjectGraphRouteHandler({ authorizeProject() {}, readProjectGraph() {} }),
    /now must be a function/,
  );
  assert.throws(() => registerProjectGraphRoute(null, {}), /requires an app with all/);
});

// ---------------------------------------------------------------------------
// 2. Happy path over the real SQLite schema + adapter
// ---------------------------------------------------------------------------

test('authorized member receives the real single-project graph via a read-only SQLite read', async () => {
  const { handler, calls } = makeHarness();
  const beforeSha = sha256File(dbPath);
  const beforeFiles = readdirSync(dbDir).sort();

  const response = await handler(getRequest());

  assert.equal(response.status, 200);
  assert.deepEqual(response.headers, { 'cache-control': 'no-store' });
  const body = response.body;
  assert.equal(body.schema, PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.version, 1);
  assert.deepEqual(body.route, { method: 'GET', path: PROJECT_GRAPH_ROUTE_PATH });
  assert.equal(body.readOnly, true);
  assert.deepEqual(body.actor, {
    source: 'verified_session',
    userId: MEMBER_USER,
    accountId: MEMBER_ACCOUNT,
  });
  assert.equal(body.projectId, PROJECT_MAIN);
  assert.deepEqual(body.adapter, {
    schema: PROJECT_GRAPH_ADAPTER_SCHEMA,
    version: PROJECT_GRAPH_ADAPTER_VERSION,
  });

  // Exactly one injected clock read, after authorization, and one reader call.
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

  // Adapter bundle fields are present top-level, never as a raw passthrough.
  assert.equal(body.graph.schema, PROJECT_DEPENDENCY_GRAPH_SCHEMA);
  assert.equal(body.graph.version, PROJECT_DEPENDENCY_GRAPH_VERSION);
  assert.equal(body.graph.graphRevision, 1);
  assert.equal(body.graph.generatedAt, NOW_ISO);
  assert.equal(body.graph.staleness.evaluatedAt, NOW_ISO);
  assert.equal(body.graph.scope.authorizedProjectIds.length, 1);
  assert.deepEqual(body.graph.scope.authorizedProjectIds, [PROJECT_MAIN]);
  assert.deepEqual(body.graph.scope.authorizedWorkspaceIds, [WS_MAIN]);
  assert.deepEqual(body.graph.scope.authorizedRepositoryIds, [REPO_MAIN]);
  assert.equal(body.graph.visibility.policy, 'authorized_scope_only');
  assert.equal(body.graph.visibility.ownershipGrantsVisibility, false);
  assert.equal(digestProjectDependencyGraph(body.graph), body.graph.digest);
  assert.deepEqual(body.graph.corrections, []);
  assert.equal(body.provenance.schema, PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(body.provenance.readOnly, true);
  assert.deepEqual(body.provenance.scope, {
    projects: 1,
    workspaces: 1,
    repositories: 1,
    excludedProjects: 2,
    excludedWorkspaces: 2,
    excludedRepositories: 2,
  });
  assert.deepEqual(body.provenance.observations, {
    supplied: 3,
    authorized: 1,
    excluded: 2,
    withPackageJson: 1,
    missingManifest: 0,
    invalidManifest: 0,
    projectsWithoutObservation: 0,
  });
  assert.equal(body.provenance.mapped.nodes, body.graph.nodes.length);
  assert.equal(body.provenance.mapped.edges, body.graph.edges.length);
  assert.ok(body.graph.nodes.length > 0);
  assert.ok(body.graph.edges.length > 0);

  const projectNode = body.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN));
  assert.ok(projectNode);
  assert.equal(projectNode.kind, 'project');
  assert.equal(projectNode.projectId, PROJECT_MAIN);
  const contractNodeId = projectGraphContractNodeId(PROJECT_MAIN, 'orders-api');
  assert.ok(body.graph.nodes.some((node) => node.id === contractNodeId));
  assert.ok(body.graph.edges.some((edge) => edge.to === contractNodeId));
  assert.ok(body.graph.nodes.some((node) => node.id === 'manifest:' + PROJECT_MAIN + ':package.json'));
  assert.ok(body.graph.nodes.some((node) => node.id === 'package:@acme/main'));
  assert.ok(body.graph.nodes.every((node) => node.projectId === null || node.projectId === PROJECT_MAIN));

  // Every route limitation and every adapter limitation is present exactly once.
  for (const entry of [...PROJECT_GRAPH_ROUTE_LIMITATIONS, ...PROJECT_GRAPH_ADAPTER_LIMITATIONS]) {
    assert.equal(body.limitations.filter((value) => value === entry).length, 1);
  }

  // Content-free: no persisted descriptions/paths/URLs/tokens or private identity fields.
  const json = JSON.stringify(body);
  for (const sentinel of [
    RAW_TOKEN,
    PROJECT_DESCRIPTION_SENTINEL,
    PRODUCT_SENTINEL,
    DOMAIN_SENTINEL,
    PROJECT_PATH_SENTINEL,
    REPO_URL_SENTINEL,
    REPO_PATH_SENTINEL,
    SCRIPT_SENTINEL,
    OBSERVATION_SENTINEL,
    MEMBER_DISPLAY_NAME,
    MEMBER_EMAIL,
    PROJECT_OTHER,
    PROJECT_HIDDEN,
    OTHER_PROJECT_NAME,
    HIDDEN_PROJECT_NAME,
    HIDDEN_WORKSPACE_NAME,
    REPO_OTHER,
    REPO_HIDDEN,
    WS_OTHER,
    WS_HIDDEN,
  ]) {
    assert.equal(json.includes(sentinel), false, `response leaked ${sentinel}`);
  }
  assert.equal(/gh[pousr]_[A-Za-z0-9_]{12,}/.test(json), false);

  // The read-only SQLite read leaves the database bytes and sidecar set untouched.
  assert.equal(sha256File(dbPath), beforeSha);
  assert.deepEqual(readdirSync(dbDir).sort(), beforeFiles);
});

test('identity/actor is derived from the verified session and request extras are never read', async () => {
  const { handler, calls } = makeHarness();
  const attacker = {
    actor: { userId: 'attacker-user-w433', accountId: 'attacker-account-w433' },
    ownerId: 'attacker-owner-w433',
    role: 'owner',
    isOwner: true,
    scope: { authorizedProjectIds: [PROJECT_OTHER, PROJECT_HIDDEN] },
    params: { projectId: PROJECT_OTHER },
    query: { projectId: PROJECT_OTHER, ownerId: 'attacker-owner-w433' },
    body: { projectId: PROJECT_OTHER, observations: [{ projectId: PROJECT_OTHER }] },
    headers: { 'x-owner': 'attacker-owner-w433' },
    observations: [{ projectId: PROJECT_OTHER, packageJson: { name: '@attacker/evil' } }],
    now: NOW + 999999,
    dbPath: '/tmp/ATTACKER_W433_PATH/private.db',
    authorizedProjectIds: [PROJECT_OTHER],
  };
  const response = await handler(getRequest(attacker));

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.actor, {
    source: 'verified_session',
    userId: MEMBER_USER,
    accountId: MEMBER_ACCOUNT,
  });
  assert.deepEqual(Object.keys(response.body.actor), ['source', 'userId', 'accountId']);
  assert.deepEqual(response.body.graph.scope.authorizedProjectIds, [PROJECT_MAIN]);
  assert.deepEqual(response.body.graph.scope.authorizedWorkspaceIds, [WS_MAIN]);
  assert.deepEqual(response.body.graph.scope.authorizedRepositoryIds, [REPO_MAIN]);

  const json = JSON.stringify(response.body);
  for (const sentinel of ['attacker-user-w433', 'attacker-account-w433', 'attacker-owner-w433',
    '@attacker/evil', '/tmp/ATTACKER_W433_PATH/private.db']) {
    assert.equal(json.includes(sentinel), false, `request extra was echoed: ${sentinel}`);
  }
  assert.equal(calls.authorize[0].length, 2);
  assert.equal(calls.read[0].length, 2);
  assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
  assert.equal(calls.nowArgs.length, 0);
});

// ---------------------------------------------------------------------------
// 3. Auth / method / project id failures
// ---------------------------------------------------------------------------

test('missing or malformed server session contexts fail closed with 401 before any authorization', async () => {
  const principal = MEMBER_CONTEXT.principal;
  const session = MEMBER_CONTEXT.session;
  const cases = [
    ['missing', undefined, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired],
    ['null', null, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired],
    ['non-object', 'member', PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['wrong kind', { ...MEMBER_CONTEXT, kind: 'api_key' }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['no principal', { ...MEMBER_CONTEXT, principal: null }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['no session', { ...MEMBER_CONTEXT, session: null }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['empty userId', { ...MEMBER_CONTEXT, principal: { ...principal, userId: '' } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['numeric accountId', { ...MEMBER_CONTEXT, principal: { ...principal, accountId: 7 } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['inactive principal', { ...MEMBER_CONTEXT, principal: { ...principal, status: 'suspended' } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['session/account mismatch', { ...MEMBER_CONTEXT, session: { ...session, accountId: OUTSIDER_ACCOUNT } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
    ['revoked session', { ...MEMBER_CONTEXT, session: { ...session, revokedAt: RECENT } }, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid],
  ];

  for (const [label, authContext, expectedCode] of cases) {
    const { handler, calls } = makeHarness();
    const response = await handler({ method: 'GET', authContext, projectId: PROJECT_MAIN });
    assert.equal(response.status, 401, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error']);
    assert.equal(response.body.error, expectedCode === PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired ? 'not signed in' : 'invalid authentication context', label);
    assert.equal(response.body.code, expectedCode, label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    assert.equal(calls.authorize.length, 0, label);
    assert.equal(calls.now, 0, label);
    assert.equal(calls.read.length, 0, label);
  }
});

test('only GET is accepted; every other method fails 405 with Allow: GET before authorization', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'get', undefined]) {
    const { handler, calls } = makeHarness();
    const response = await handler({ method, authContext: MEMBER_CONTEXT, projectId: PROJECT_MAIN });
    assert.equal(response.status, 405, String(method));
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
    assert.equal(response.body.error, 'method not allowed; use GET');
    assert.equal(response.headers.allow, 'GET');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(calls.authorize.length, 0);
    assert.equal(calls.now, 0);
    assert.equal(calls.read.length, 0);
  }
});

test('malformed or missing project identifiers fail 400 with a clean error before authorization', async () => {
  const invalid = [
    undefined, null, '', '   ', ' p-w433-main', 'p-w433-main ', 'a/b', 'a\\b', '.', '..',
    'p\u0000x', 'p\nx', 123, {}, 'x'.repeat(161),
  ];
  for (const projectId of invalid) {
    const { handler, calls } = makeHarness();
    const response = await handler({ method: 'GET', authContext: MEMBER_CONTEXT, projectId });
    assert.equal(response.status, 400, JSON.stringify(projectId));
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId);
    assert.equal(response.body.error, 'projectId must be a single non-empty path segment');
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error']);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(calls.authorize.length, 0);
    assert.equal(calls.now, 0);
    assert.equal(calls.read.length, 0);
  }
  // A 160-character identifier is accepted by syntax (and still goes to authz).
  const { handler, calls } = makeHarness();
  const response = await handler({ method: 'GET', authContext: MEMBER_CONTEXT, projectId: 'p'.repeat(160) });
  assert.equal(response.status, 404);
  assert.equal(calls.authorize.length, 1);
  assert.equal(calls.authorize[0][1], 'p'.repeat(160));
});

// ---------------------------------------------------------------------------
// 4. Membership decisions: 403 / 404 and fail-closed malformed results
// ---------------------------------------------------------------------------

test('project membership denials map to fixed 404/403 errors and never read the graph', async () => {
  const cases = [
    ['role lacks read', {}, LIMITED_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
    ['foreign project', {}, OUTSIDER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
    ['allowed false', { authorizeProject: () => ({ allowed: false }) }, MEMBER_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
    ['denied 404', { authorizeProject: () => ({ allowed: false, status: 404 }) }, MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
    ['denied not-found code', { authorizeProject: () => ({ allowed: false, code: 'authz/not-found' }) }, MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
    ['denied 403 code', { authorizeProject: () => ({ allowed: false, status: 403, code: 'authz/resource-archived' }) }, MEMBER_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
    ['authorizer throws 403', { authorizeProject: () => { const e = new Error('raw authz detail'); e.code = 'authz/forbidden'; throw e; } }, MEMBER_CONTEXT, 403, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden, 'project graph is not readable for this principal'],
    ['authorizer throws 404', { authorizeProject: () => { const e = new Error('raw not-found detail'); e.code = 'authz/not-found'; throw e; } }, MEMBER_CONTEXT, 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound, 'project not found for this principal'],
    ['authorizer throws session invalid', { authorizeProject: () => { const e = new Error('raw session detail'); e.code = 'session/invalid'; throw e; } }, MEMBER_CONTEXT, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'],
  ];

  for (const [label, overrides, authContext, status, code, message] of cases) {
    const { handler, calls } = makeHarness(overrides);
    const response = await handler(getRequest({ authContext }));
    assert.equal(response.status, status, label);
    assert.deepEqual(response.body, { error: message, code }, label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    assert.equal(calls.authorize.length, 1, label);
    assert.equal(calls.now, 0, label);
    assert.equal(calls.read.length, 0, label);
    assert.equal(JSON.stringify(response.body).includes('raw '), false, label);
  }
});

test('malformed or throwing authorizers fail closed without exposing raw error text', async () => {
  const cases = [
    ['null decision', () => null, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidAuthorizationResult],
    ['boolean decision', () => true, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidAuthorizationResult],
    ['string decision', () => 'allowed', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidAuthorizationResult],
    ['generic throw', () => { throw new Error('W433_RAW_AUTH_SECRET /Users/w433/private.db'); }, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError],
  ];
  for (const [label, authorizeProject, status, code] of cases) {
    const { handler, calls } = makeHarness({ authorizeProject });
    const response = await handler(getRequest());
    assert.equal(response.status, status, label);
    assert.equal(response.body.code, code, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
    assert.equal(JSON.stringify(response.body).includes('W433_RAW_AUTH_SECRET'), false, label);
    assert.equal(calls.now, 0, label);
    assert.equal(calls.read.length, 0, label);
  }
});

// ---------------------------------------------------------------------------
// 5. Injected clock
// ---------------------------------------------------------------------------

test('invalid injected clocks fail closed before the graph read; a valid clock is passed through', async () => {
  const invalidClocks = [
    () => NaN,
    () => Infinity,
    () => '2026-12-23',
    () => 'not-a-time',
    () => ({ now: NOW }),
    () => true,
    () => { throw new Error('W433_CLOCK_SECRET /Users/w433/private-clock'); },
  ];
  for (const now of invalidClocks) {
    const { handler, calls } = makeHarness({ now });
    const response = await handler(getRequest());
    assert.equal(response.status, 500);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration);
    assert.equal(response.body.error, 'project graph route has no valid injected clock');
    assert.equal(JSON.stringify(response.body).includes('W433_CLOCK_SECRET'), false);
    assert.equal(calls.authorize.length, 1);
    assert.equal(calls.now, 1);
    assert.equal(calls.read.length, 0);
  }

  // Date and canonical ISO strings are accepted and canonicalised once.
  for (const now of [() => new Date(NOW), () => NOW_ISO, () => NOW]) {
    const { handler, calls } = makeHarness({ now });
    const response = await handler(getRequest());
    assert.equal(response.status, 200);
    assert.equal(response.body.graph.generatedAt, NOW_ISO);
    assert.deepEqual(calls.read[0][1], { now: NOW_ISO });
    assert.equal(calls.now, 1);
  }
});

// ---------------------------------------------------------------------------
// 6. Reader bundle validation and safety net
// ---------------------------------------------------------------------------

test('rejects malformed, mis-scoped, mismatched-clock or extra-field reader bundles', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const other = loadBundle(PROJECT_OTHER);
  const variants = [];
  variants.push(['null result', null]);
  variants.push(['string result', 'not a bundle']);
  variants.push(['extra bundle field', { ...valid, extra: 'W433_READER_EXTRA_SENTINEL' }]);
  variants.push(['wrong adapter schema', { ...valid, schema: 'shall.other.v1' }]);
  variants.push(['readOnly false', { ...valid, readOnly: false }]);
  variants.push(['empty limitations', { ...valid, limitations: [] }]);
  variants.push(['bad limitation entry', { ...valid, limitations: [''] }]);
  variants.push(['oversized limitation', { ...valid, limitations: ['x'.repeat(501)] }]);
  variants.push(['bad provenance schema', { ...valid, provenance: { ...valid.provenance, schema: 'shall.other.v1' } }]);
  variants.push(['extra provenance field', { ...valid, provenance: { ...valid.provenance, extra: 'W433_READER_EXTRA_SENTINEL' } }]);
  {
    const bundle = cloneJson(valid);
    bundle.graph.extra = 'W433_READER_EXTRA_SENTINEL';
    variants.push(['extra graph field', bundle]);
  }
  {
    const bundle = cloneJson(valid);
    bundle.graph.nodes[0].extra = 'W433_READER_EXTRA_SENTINEL';
    variants.push(['extra node field', bundle]);
  }
  {
    const bundle = cloneJson(valid);
    bundle.graph.digest = '0'.repeat(64);
    variants.push(['digest mismatch', bundle]);
  }
  {
    const bundle = cloneJson(valid);
    bundle.graph.generatedAt = new Date(NOW + 60_000).toISOString();
    variants.push(['generatedAt differs from injected clock', bundle]);
  }
  {
    const bundle = cloneJson(valid);
    bundle.graph.staleness.evaluatedAt = new Date(NOW + 60_000).toISOString();
    variants.push(['staleness clock differs from injected clock', bundle]);
  }
  {
    const bundle = cloneJson(valid);
    bundle.graph.scope.authorizedProjectIds = [PROJECT_OTHER];
    variants.push(['foreign project scope', bundle]);
  }
  {
    const bundle = cloneJson(valid);
    bundle.graph.nodes[0].projectId = PROJECT_OTHER;
    variants.push(['foreign project node', bundle]);
  }
  variants.push(['real bundle for another project', other]);

  for (const [label, variant] of variants) {
    const { handler, calls } = makeHarness({ readProjectGraph: async () => variant });
    const response = await handler(getRequest());
    assert.equal(response.status, 500, label);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult, label);
    assert.equal(response.body.error, 'project graph reader returned an invalid result', label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
    assert.equal(response.headers['cache-control'], 'no-store', label);
    assert.equal(JSON.stringify(response.body).includes('W433_READER_EXTRA_SENTINEL'), false, label);
    assert.equal(calls.now, 1, label);
    assert.equal(calls.read.length, 1, label);
  }
});

test('withholds a structurally valid bundle that still contains a path or credential-shaped token', async () => {
  const valid = loadBundle(PROJECT_MAIN);
  const secretToken = ['ghp', 'Z'.repeat(30)].join('_');
  const unsafeNames = [
    ['absolute path', '/Users/w433/private/secret-project.db', '/Users/w433/private/secret-project.db'],
    ['credential token', secretToken, secretToken],
  ];
  for (const [label, name, sentinel] of unsafeNames) {
    const bundle = cloneJson(valid);
    bundle.graph.nodes.find((node) => node.id === projectGraphProjectNodeId(PROJECT_MAIN)).name = name;
    bundle.graph.digest = digestProjectDependencyGraph(bundle.graph);
    const { handler, calls } = makeHarness({ readProjectGraph: async () => bundle });
    const response = await handler(getRequest());
    assert.equal(response.status, 500, label);
    assert.equal(response.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse, label);
    assert.equal(response.body.error, 'project graph response withheld: unsafe content detected', label);
    assert.equal(JSON.stringify(response.body).includes(sentinel), false, label);
    assert.equal(calls.now, 1, label);
    assert.equal(calls.read.length, 1, label);
  }
});

// ---------------------------------------------------------------------------
// 7. Adapter/read failure mapping (fixed messages only)
// ---------------------------------------------------------------------------

test('maps storage and adapter failures to fixed error bodies without leaking raw messages', async () => {
  const cases = [
    ['sqlite_read_failed', 'project_graph/sqlite_read_failed', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['sqlite_open_failed', 'project_graph/sqlite_open_failed', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['invalid_db', 'project_graph/invalid_db', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['invalid_db_path', 'project_graph/invalid_db_path', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['invalid_sources', 'project_graph/invalid_sources', 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['empty_authorized_scope', 'project_graph/empty_authorized_scope', 404, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound],
    ['invalid_observations', 'project_graph/invalid_observations', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration],
    ['invalid_scope', 'project_graph/invalid_scope', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration],
    ['missing_clock', 'missing_clock', 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration],
  ];
  for (const [label, errorCode, status, code] of cases) {
    const raw = `W433_RAW_READER_SECRET /Users/w433/private/graph.db ${errorCode}`;
    const { handler } = makeHarness({
      readProjectGraph: () => { const e = new Error(raw); e.code = errorCode; throw e; },
    });
    const response = await handler(getRequest());
    assert.equal(response.status, status, label);
    assert.equal(response.body.code, code, label);
    assert.equal(JSON.stringify(response.body).includes('W433_RAW_READER_SECRET'), false, label);
    assert.equal(JSON.stringify(response.body).includes('/Users/w433'), false, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  }

  // Raw node:sqlite failures and generic errors are also reduced to fixed messages.
  const rawCases = [
    ['raw corrupt sqlite', Object.assign(new Error('W433_RAW_SQLITE file is not a database'), { errcode: 26 }), 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt],
    ['raw sqlite error', Object.assign(new Error('W433_RAW_SQLITE disk I/O error'), { errcode: 5 }), 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable],
    ['generic reader error', new Error('W433_RAW_READER_SECRET /Users/w433/private/graph.db'), 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.internalError],
  ];
  for (const [label, error, status, code] of rawCases) {
    const { handler } = makeHarness({ readProjectGraph: () => { throw error; } });
    const response = await handler(getRequest());
    assert.equal(response.status, status, label);
    assert.equal(response.body.code, code, label);
    assert.equal(JSON.stringify(response.body).includes('W433_RAW'), false, label);
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], label);
  }
});

// ---------------------------------------------------------------------------
// 8. Thin Hono adapter for app.js (isolated in-process, no server)
// ---------------------------------------------------------------------------

test('registerProjectGraphRoute wires the Hono path param, headers, auth context and method', async () => {
  const app = new Hono();
  const calls = { authorize: 0, read: 0 };
  app.use('/api/v1/v7/projects/*', async (c, next) => {
    c.set('authContext', c.req.header('x-test-no-auth') === '1' ? null : MEMBER_CONTEXT);
    await next();
  });
  const handler = registerProjectGraphRoute(app, {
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
  assert.equal(typeof handler, 'function');
  const path = `/api/v1/v7/projects/${encodeURIComponent(PROJECT_MAIN)}/graph`;

  const ok = await app.request(path);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const body = await ok.json();
  assert.equal(body.schema, PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.projectId, PROJECT_MAIN);
  assert.equal(body.graph.schema, PROJECT_DEPENDENCY_GRAPH_SCHEMA);
  assert.equal(calls.authorize, 1);
  assert.equal(calls.read, 1);

  const post = await app.request(path, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.equal((await post.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
  assert.equal(calls.authorize, 1);
  assert.equal(calls.read, 1);

  const anon = await app.request(path, { headers: { 'x-test-no-auth': '1' } });
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
  assert.equal(calls.authorize, 1);
  assert.equal(calls.read, 1);
});

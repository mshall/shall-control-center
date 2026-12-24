// V7.1 P1-08 — persisted project/workspace/repository rows + caller-supplied
// manifest observations -> projectDependencyGraph adapter.
//
// Fixtures use the real 70-migration schema in temp SQLite files (tenants /
// organizations / workspaces / projects / repositories) and synthetic package.json
// / contract observations. No app server, real repository, network, prompt text,
// owner data or real secret is touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../../packages/shall-store/src/migrate.js';
import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  ProjectDependencyGraphError,
  assessProjectDependencyGraphChange,
  digestProjectDependencyGraph,
} from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  PROJECT_GRAPH_ADAPTER_CHANGE_SCHEMA,
  PROJECT_GRAPH_ADAPTER_INPUT_SCHEMA,
  PROJECT_GRAPH_ADAPTER_LIMITATIONS,
  PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_GRAPH_ADAPTER_SCHEMA,
  PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA,
  PROJECT_GRAPH_ADAPTER_UNKNOWNS,
  PROJECT_GRAPH_ADAPTER_VERSION,
  ProjectGraphAdapterError,
  assessProjectGraphChangeBundle,
  assessProjectGraphChangeFromSqlite,
  buildProjectGraphBundle,
  buildProjectGraphFromSqlite,
  loadProjectGraphSources,
  mapProjectGraphInput,
  projectGraphContractNodeId,
  projectGraphProjectNodeId,
} from '../src/projectGraphAdapter.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const FUTURE = new Date(NOW + DAY).toISOString();

const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);

const TENANT = 'tenant-w383';
const ORG = 'org-w383';

const WS_A = 'ws-w383-a';
const WS_B = 'ws-w383-b';
const WS_HIDDEN = 'ws-w383-hidden';
const WS_RESTRICTED = 'ws-w383-restricted';

const PROJECT_A = 'p-w383-identity';
const PROJECT_B = 'p-w383-billing';
const PROJECT_HIDDEN = 'p-w383-hidden';
const PROJECT_RESTRICTED = 'p-w383-restricted';

const REPO_A = 'repo-w383-identity';
const REPO_B = 'repo-w383-billing';
const REPO_HIDDEN = 'repo-w383-hidden';
const REPO_RESTRICTED = 'repo-w383-restricted';

const PROJECT_A_NAME = 'Identity API ghp_w383SyntheticTokenABCDEFGH';
const CONTRACT_A_NAME = 'Orders API ghp_w383ContractTokenABCDEFGH';
const HIDDEN_PROJECT_NAME = 'W383_HIDDEN_PROJECT_NAME_SENTINEL';
const HIDDEN_WORKSPACE_NAME = 'W383_HIDDEN_WORKSPACE_NAME_SENTINEL';
const RESTRICTED_PROJECT_NAME = 'W383_RESTRICTED_PROJECT_NAME_SENTINEL';
const PROJECT_DESCRIPTION_SENTINEL = 'W383_PROJECT_DESCRIPTION_SENTINEL';
const PROJECT_PRODUCT_SENTINEL = 'W383_PRODUCT_NAME_SENTINEL';
const PROJECT_DOMAIN_SENTINEL = 'w383-domain-sentinel.invalid';
const PROJECT_PATH_SENTINEL = '/tmp/W383_PROJECT_REPO_PATH_SENTINEL';
const REPO_URL_SENTINEL = 'https://w383-user:w383-pass@example.invalid/acme/identity.git';
const REPO_PATH_SENTINEL = '/tmp/W383_REPO_LOCAL_PATH_SENTINEL/identity';
const MANIFEST_SCRIPT_SENTINEL = 'W383_MANIFEST_SCRIPT_SECRET_SENTINEL';
const OBSERVATION_SENTINEL = 'W383_OBSERVATION_SECRET_SENTINEL';
const CONTRACT_DESCRIPTION_SENTINEL = 'W383_CONTRACT_DESCRIPTION_SENTINEL';

const BASE_SCOPE = { authorizedProjectIds: [PROJECT_A, PROJECT_B] };

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w383-project-graph-'));
  const path = join(dir, 'graph.db');
  const db = new DatabaseSync(path);
  let applied = [];
  try {
    db.exec('PRAGMA journal_mode = WAL');
    applied = migrate(db);
    // Keep the read-only byte assertion exact (no WAL/shm sidecars).
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path, applied };
}

function seedFixture(db) {
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, 'w383', 'W383 Tenant');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W383 Org');
  const insertWorkspace = db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)');
  insertWorkspace.run(WS_A, ORG, 'Workspace A');
  insertWorkspace.run(WS_B, ORG, 'Workspace B');
  insertWorkspace.run(WS_HIDDEN, ORG, HIDDEN_WORKSPACE_NAME);
  insertWorkspace.run(WS_RESTRICTED, ORG, 'Restricted Workspace');

  const insertProject = db.prepare(
    'INSERT INTO projects (id, workspace_id, name, product_name, description, domain, kind, repo_url, repo_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insertProject.run(PROJECT_A, WS_A, PROJECT_A_NAME, PROJECT_PRODUCT_SENTINEL, PROJECT_DESCRIPTION_SENTINEL, PROJECT_DOMAIN_SENTINEL, 'existing', REPO_URL_SENTINEL, PROJECT_PATH_SENTINEL);
  insertProject.run(PROJECT_B, WS_B, 'Billing App', 'Billing Product', 'Billing description', 'billing.invalid', 'existing', 'https://example.invalid/acme/billing.git', '/tmp/w383-billing-path');
  insertProject.run(PROJECT_HIDDEN, WS_HIDDEN, HIDDEN_PROJECT_NAME, 'Hidden Product', 'Hidden description', 'hidden.invalid', 'existing', 'https://example.invalid/acme/hidden.git', '/tmp/w383-hidden-path');
  insertProject.run(PROJECT_RESTRICTED, WS_RESTRICTED, RESTRICTED_PROJECT_NAME, 'Restricted Product', 'Restricted description', 'restricted.invalid', 'existing', 'https://example.invalid/acme/restricted.git', '/tmp/w383-restricted-path');

  const insertRepo = db.prepare(
    'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insertRepo.run(REPO_A, PROJECT_A, 'github', 'acme', 'identity', REPO_URL_SENTINEL, 'main', REPO_PATH_SENTINEL);
  insertRepo.run(REPO_B, PROJECT_B, 'github', 'acme', 'billing', 'https://example.invalid/acme/billing.git', 'main', '/tmp/w383-billing-repo');
  insertRepo.run(REPO_HIDDEN, PROJECT_HIDDEN, 'github', 'acme', 'hidden', 'https://example.invalid/acme/hidden.git', 'main', '/tmp/w383-hidden-repo');
  insertRepo.run(REPO_RESTRICTED, PROJECT_RESTRICTED, 'github', 'acme', 'restricted', 'https://example.invalid/acme/restricted.git', 'main', '/tmp/w383-restricted-repo');
}

function newFixture(t) {
  const dbInfo = tempDb(t);
  const db = new DatabaseSync(dbInfo.path);
  try {
    seedFixture(db);
  } finally {
    db.close();
  }
  return dbInfo;
}

function baseObservations() {
  return [
    {
      projectId: PROJECT_A,
      packageJson: {
        name: '@acme/identity',
        version: '1.2.0',
        dependencies: {},
        devDependencies: { '@acme/testing': '^1.0.0' },
        scripts: { postinstall: MANIFEST_SCRIPT_SENTINEL },
        config: { token: MANIFEST_SCRIPT_SENTINEL },
      },
      contracts: [{
        key: 'orders-api',
        kind: 'api_spec',
        name: CONTRACT_A_NAME,
        version: '1.0.0',
        revision: REV_B,
        previousRevision: REV_A,
        observedAt: RECENT,
        description: CONTRACT_DESCRIPTION_SENTINEL,
      }],
      revision: REV_B,
      previousRevision: REV_A,
      observedAt: RECENT,
      description: OBSERVATION_SENTINEL,
      env: { SECRET: OBSERVATION_SENTINEL },
    },
    {
      projectId: PROJECT_B,
      packageJson: {
        name: '@acme/billing',
        version: '0.5.0',
        dependencies: { '@acme/identity': '^1.0.0' },
        peerDependencies: {},
      },
      consumes: [{ ownerProjectId: PROJECT_A, contractKey: 'orders-api', revision: REV_B, observedAt: RECENT }],
      observedAt: RECENT,
    },
    {
      projectId: PROJECT_HIDDEN,
      packageJson: { name: '@acme/hidden', version: '9.9.9', dependencies: {} },
      contracts: [{ key: 'hidden-api', kind: 'api_spec', name: 'Hidden API' }],
      observedAt: RECENT,
    },
    {
      projectId: PROJECT_RESTRICTED,
      packageJson: { name: '@acme/restricted', version: '8.8.8' },
      observedAt: RECENT,
    },
  ];
}

function loadSources(path, scope) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return loadProjectGraphSources(db, scope);
  } finally {
    db.close();
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function nodeById(graph, id) {
  return graph.nodes.find((node) => node.id === id);
}

function edgeById(graph, id) {
  return graph.edges.find((edge) => edge.id === id);
}

function adapterErrorCode(code) {
  return (error) => {
    assert.ok(error instanceof ProjectGraphAdapterError, `expected ProjectGraphAdapterError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  };
}

const DEP_EDGE_B_IDENTITY = `dependency:${PROJECT_B}:@acme/identity`;
const DEP_EDGE_A_TESTING = `dependency:${PROJECT_A}:@acme/testing`;
const CONSUME_EDGE_ID = `contract-use:${PROJECT_B}:${PROJECT_A}:orders-api`;

// ---------------------------------------------------------------------------

test('real 70 migrations: only authorized persisted rows are returned, with redacted labels', (t) => {
  const { path, applied } = newFixture(t);
  assert.equal(applied.length, 70);
  assert.equal(new Set(applied).size, 70);
  {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const migrated = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get();
      assert.equal(migrated.n, 70);
      const columns = db.prepare('PRAGMA table_info(projects)').all().map((row) => row.name);
      for (const column of ['id', 'workspace_id', 'name', 'description', 'repo_url', 'repo_path']) {
        assert.ok(columns.includes(column), `projects.${column} must exist after migration 0067`);
      }
    } finally {
      db.close();
    }
  }

  const sources = loadSources(path, BASE_SCOPE);
  assert.equal(sources.schema, PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA);
  assert.equal(sources.version, PROJECT_GRAPH_ADAPTER_VERSION);
  assert.equal(sources.readOnly, true);
  assert.equal(sources.source, 'sqlite');
  assert.equal(Object.isFrozen(sources), true);
  assert.equal(Object.isFrozen(sources.projects[0]), true);

  assert.deepEqual(sources.scope.authorizedProjectIds, [PROJECT_A, PROJECT_B].sort());
  assert.deepEqual(sources.scope.authorizedWorkspaceIds, [WS_A, WS_B].sort());
  assert.deepEqual(sources.scope.authorizedRepoIds, [REPO_A, REPO_B].sort());
  assert.deepEqual(sources.scope.restrictedProjectIds, []);
  assert.deepEqual(sources.projects.map((row) => row.id), [PROJECT_B, PROJECT_A].sort());
  assert.deepEqual(sources.workspaces.map((row) => row.id), [WS_A, WS_B].sort());
  assert.deepEqual(sources.repositories.map((row) => row.id), [REPO_A, REPO_B].sort());
  assert.deepEqual(sources.counts, { workspaces: 2, projects: 2, repositories: 2 });
  assert.deepEqual(sources.excluded, { workspaces: 2, projects: 2, repositories: 2 });

  // Only the allowlisted content columns are present; no URL/path/description.
  const serializedSources = JSON.stringify(sources);
  for (const forbidden of [
    PROJECT_HIDDEN,
    PROJECT_RESTRICTED,
    REPO_HIDDEN,
    WS_HIDDEN,
    HIDDEN_PROJECT_NAME,
    HIDDEN_WORKSPACE_NAME,
    RESTRICTED_PROJECT_NAME,
    'w383-pass',
    'example.invalid',
    'W383_REPO_LOCAL_PATH_SENTINEL',
    'W383_PROJECT_REPO_PATH_SENTINEL',
    PROJECT_DESCRIPTION_SENTINEL,
    PROJECT_PRODUCT_SENTINEL,
    PROJECT_DOMAIN_SENTINEL,
    'ghp_w383SyntheticTokenABCDEFGH',
  ]) {
    assert.equal(serializedSources.includes(forbidden), false, `sources must not contain ${forbidden}`);
  }
  assert.ok(sources.projects.some((row) => row.name.includes('[REDACTED]')));
  assert.equal(Object.keys(sources.repositories[0]).sort().join(','), 'defaultBranch,id,name,owner,projectId,provider');

  const byWorkspace = loadSources(path, { authorizedWorkspaceIds: [WS_B] });
  assert.deepEqual(byWorkspace.scope.authorizedProjectIds, [PROJECT_B]);
  assert.deepEqual(byWorkspace.scope.authorizedRepoIds, [REPO_B]);
  assert.equal(byWorkspace.excluded.projects, 3);

  const byRepo = loadSources(path, { authorizedRepoIds: [REPO_A] });
  assert.deepEqual(byRepo.scope.authorizedProjectIds, [PROJECT_A]);
  assert.deepEqual(byRepo.scope.authorizedWorkspaceIds, [WS_A]);
  assert.deepEqual(byRepo.scope.authorizedRepoIds, [REPO_A]);
});

test('restricted ids always win and invalid scope input fails closed', (t) => {
  const { path } = newFixture(t);

  const restrictedProject = loadSources(path, { authorizedProjectIds: [PROJECT_A, PROJECT_B], restrictedProjectIds: [PROJECT_B] });
  assert.deepEqual(restrictedProject.scope.authorizedProjectIds, [PROJECT_A]);
  assert.deepEqual(restrictedProject.projects.map((row) => row.id), [PROJECT_A]);
  assert.deepEqual(restrictedProject.scope.restrictedProjectIds, [PROJECT_B]);

  // A restricted repo stays out of the repo list while its explicitly authorized
  // project remains visible with repoId null (never guessed).
  const restrictedRepo = loadSources(path, { authorizedProjectIds: [PROJECT_A], restrictedRepoIds: [REPO_A] });
  assert.deepEqual(restrictedRepo.scope.authorizedProjectIds, [PROJECT_A]);
  assert.deepEqual(restrictedRepo.scope.authorizedRepoIds, []);
  assert.deepEqual(restrictedRepo.repositories, []);
  const restrictedRepoBundle = buildProjectGraphBundle(restrictedRepo, baseObservations().slice(0, 2), { now: NOW });
  assert.equal(restrictedRepoBundle.graph.nodes.some((node) => node.kind === 'repository'), false);
  assert.equal(nodeById(restrictedRepoBundle.graph, projectGraphProjectNodeId(PROJECT_A)).repoId, null);

  assert.throws(
    () => loadSources(path, { authorizedProjectIds: [PROJECT_A], restrictedProjectIds: [PROJECT_A] }),
    adapterErrorCode('project_graph/empty_authorized_scope'),
  );
  assert.throws(
    () => loadSources(path, { authorizedWorkspaceIds: [WS_A], restrictedWorkspaceIds: [WS_A] }),
    adapterErrorCode('project_graph/empty_authorized_scope'),
  );
  assert.throws(
    () => loadSources(path, { authorizedRepoIds: [REPO_A], restrictedRepoIds: [REPO_A] }),
    adapterErrorCode('project_graph/empty_authorized_scope'),
  );

  // A workspace allowlist that survives still returns only that workspace.
  const workspaceOnly = loadSources(path, { authorizedWorkspaceIds: [WS_A], restrictedProjectIds: [PROJECT_A] });
  assert.deepEqual(workspaceOnly.scope.authorizedProjectIds, []);
  assert.deepEqual(workspaceOnly.scope.authorizedWorkspaceIds, [WS_A]);
  assert.deepEqual(workspaceOnly.projects, []);

  assert.throws(() => loadSources(path, null), adapterErrorCode('project_graph/invalid_scope'));
  assert.throws(() => loadSources(path, {}), adapterErrorCode('project_graph/invalid_scope'));
  assert.throws(() => loadSources(path, { authorizedProjectIds: 'p' }), adapterErrorCode('project_graph/invalid_scope'));
  assert.throws(() => loadSources(path, { authorizedProjectIds: [''] }), adapterErrorCode('project_graph/invalid_scope'));
  assert.throws(() => loadSources(path, { authorizedProjectIds: [PROJECT_A], restrictedProjectIds: [1] }), adapterErrorCode('project_graph/invalid_scope'));
});

test('maps only observed package dependencies and contract consumption into core edges', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const mapped = mapProjectGraphInput(sources, baseObservations());

  assert.equal(mapped.schema, PROJECT_GRAPH_ADAPTER_INPUT_SCHEMA);
  assert.equal(mapped.readOnly, true);
  assert.equal(mapped.provenance.schema, PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(Object.isFrozen(mapped), true);
  assert.equal(Object.isFrozen(mapped.input), true);
  assert.equal(Object.isFrozen(mapped.input.nodes[0]), true);
  assert.equal(Object.isFrozen(mapped.input.edges[0]), true);
  assert.equal(mapped.limitations, PROJECT_GRAPH_ADAPTER_LIMITATIONS);

  assert.equal(mapped.provenance.mapped.nodes, 12);
  assert.equal(mapped.provenance.mapped.edges, 3);
  assert.equal(mapped.provenance.mapped.manifestNodes, 2);
  assert.equal(mapped.provenance.mapped.packageNodes, 3);
  assert.equal(mapped.provenance.mapped.contractNodes, 1);
  assert.equal(mapped.provenance.mapped.packageDependencyEdges, 2);
  assert.equal(mapped.provenance.mapped.contractConsumptionEdges, 1);
  assert.equal(mapped.provenance.observations.supplied, 4);
  assert.equal(mapped.provenance.observations.authorized, 2);
  assert.equal(mapped.provenance.observations.excluded, 2);
  assert.equal(mapped.provenance.observations.withPackageJson, 2);
  assert.equal(mapped.provenance.observations.missingManifest, 0);
  assert.equal(mapped.provenance.observations.invalidManifest, 0);
  assert.equal(mapped.provenance.observations.projectsWithoutObservation, 0);
  assert.equal(mapped.provenance.scope.excludedProjects, 2);
  assert.equal(mapped.provenance.scope.excludedWorkspaces, 2);
  assert.equal(mapped.provenance.scope.excludedRepositories, 2);

  assert.deepEqual(mapped.input.edges.map((edge) => edge.id), [CONSUME_EDGE_ID, DEP_EDGE_A_TESTING, DEP_EDGE_B_IDENTITY].sort());
  assert.deepEqual([...new Set(mapped.input.edges.map((edge) => edge.kind))].sort(), ['consumes_api', 'depends_on']);

  const consumeEdge = edgeById(mapped.input, CONSUME_EDGE_ID);
  assert.equal(consumeEdge.kind, 'consumes_api');
  assert.equal(consumeEdge.from, projectGraphProjectNodeId(PROJECT_B));
  assert.equal(consumeEdge.to, projectGraphContractNodeId(PROJECT_A, 'orders-api'));
  assert.equal(consumeEdge.confidence, 'declared');
  assert.equal(consumeEdge.pinnedRevision, REV_B);
  assert.equal(consumeEdge.lastValidatedAt, RECENT);
  assert.deepEqual(consumeEdge.source, { kind: 'contract_observation', ref: 'contracts#consumes' });
  assert.deepEqual(consumeEdge.unknowns, []);

  const internalEdge = edgeById(mapped.input, DEP_EDGE_B_IDENTITY);
  assert.equal(internalEdge.kind, 'depends_on');
  assert.equal(internalEdge.from, projectGraphProjectNodeId(PROJECT_B));
  assert.equal(internalEdge.to, 'package:@acme/identity');
  assert.equal(internalEdge.confidence, 'declared');
  assert.equal(internalEdge.pinnedRevision, null);
  assert.equal(internalEdge.lastValidatedAt, RECENT);
  assert.deepEqual(internalEdge.source, { kind: 'package_json', ref: 'package.json#dependencies' });
  assert.deepEqual(internalEdge.unknowns, []);

  const externalEdge = edgeById(mapped.input, DEP_EDGE_A_TESTING);
  assert.equal(externalEdge.to, `package:${PROJECT_A}:@acme/testing`);
  assert.deepEqual(externalEdge.source, { kind: 'package_json', ref: 'package.json#devDependencies' });
  assert.deepEqual(externalEdge.unknowns, ['dev_dependency', 'external_package']);
  assert.equal(nodeById(mapped.input, externalEdge.to).lastValidatedAt, null);

  const bucket = mapped.input.scope;
  assert.deepEqual(bucket.authorizedProjectIds, [PROJECT_A, PROJECT_B].sort());
  assert.deepEqual(bucket.restrictedProjectIds, []);

  const contractNode = nodeById(mapped.input, projectGraphContractNodeId(PROJECT_A, 'orders-api'));
  assert.equal(contractNode.kind, 'api_spec');
  assert.equal(contractNode.revision, REV_B);
  assert.equal(contractNode.previousRevision, REV_A);
  assert.equal(contractNode.lastValidatedAt, RECENT);
  assert.equal(contractNode.unknowns.includes('package_name_missing'), false);
  assert.equal(nodeById(mapped.input, projectGraphContractNodeId(PROJECT_B, 'orders-api')), undefined);
});

test('builds a frozen deterministic graph from SQLite; observation order and map form do not change the digest', (t) => {
  const { path } = newFixture(t);
  const observations = baseObservations();
  const observationsBefore = JSON.stringify(observations);

  const bundle = buildProjectGraphFromSqlite(path, BASE_SCOPE, observations, { now: NOW });
  assert.equal(bundle.schema, PROJECT_GRAPH_ADAPTER_SCHEMA);
  assert.equal(bundle.version, PROJECT_GRAPH_ADAPTER_VERSION);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.graph.schema, PROJECT_DEPENDENCY_GRAPH_SCHEMA);
  assert.equal(bundle.graph.generatedAt, new Date(NOW).toISOString());
  assert.equal(bundle.graph.digest, digestProjectDependencyGraph(bundle.graph));
  assert.equal(/^[0-9a-f]{64}$/.test(bundle.graph.digest), true);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.graph), true);
  assert.equal(Object.isFrozen(bundle.graph.nodes[0]), true);
  assert.equal(Object.isFrozen(bundle.graph.edges[0]), true);
  assert.deepEqual(bundle.limitations, PROJECT_GRAPH_ADAPTER_LIMITATIONS);

  const graph = bundle.graph;
  assert.equal(nodeById(graph, projectGraphProjectNodeId(PROJECT_A)).name, 'Identity API [REDACTED]');
  assert.equal(nodeById(graph, projectGraphContractNodeId(PROJECT_A, 'orders-api')).name, 'Orders API [REDACTED]');
  assert.deepEqual(graph.summary.edgesByKind.depends_on, 2);
  assert.deepEqual(graph.summary.edgesByKind.consumes_api, 1);
  assert.deepEqual(graph.summary.confidence, { pinned: 0, declared: 3, inferred: 0, unknown: 0 });
  assert.equal(graph.summary.edgeCount, 3);
  assert.equal(graph.summary.nodeCount, 12);
  assert.equal(graph.summary.staleEdgeCount, 2);
  assert.equal(graph.summary.staleNodeCount, 5);
  assert.equal(graph.summary.opaqueExcludedNodeCount, 0);
  assert.equal(graph.visibility.policy, 'authorized_scope_only');
  assert.equal(graph.visibility.ownershipGrantsVisibility, false);

  const internalEdge = edgeById(graph, DEP_EDGE_B_IDENTITY);
  assert.equal(internalEdge.stale, true);
  assert.ok(internalEdge.staleReasons.includes('revision_unpinned'));
  assert.ok(internalEdge.unknowns.includes('pinned_revision_missing'));
  assert.equal(internalEdge.staleReasons.includes('never_validated'), false);
  const consumeEdge = edgeById(graph, CONSUME_EDGE_ID);
  assert.equal(consumeEdge.stale, false);
  assert.deepEqual(consumeEdge.staleReasons, []);

  // Reversed array order, reversed consumes arrays and the keyed-map form all
  // produce byte-identical canonical graphs.
  const reversed = clone(observations).reverse();
  for (const observation of reversed) {
    if (Array.isArray(observation.consumes)) observation.consumes.reverse();
  }
  const reversedBundle = buildProjectGraphBundle(loadSources(path, BASE_SCOPE), reversed, { now: NOW });
  assert.equal(reversedBundle.graph.digest, bundle.graph.digest);
  assert.deepEqual(reversedBundle.graph, bundle.graph);
  assert.equal(JSON.stringify(reversedBundle.provenance), JSON.stringify(bundle.provenance));

  const keyed = {};
  for (const observation of observations) keyed[observation.projectId] = observation;
  const keyedBundle = buildProjectGraphFromSqlite(path, BASE_SCOPE, keyed, { now: NOW });
  assert.equal(keyedBundle.graph.digest, bundle.graph.digest);
  assert.equal(keyedBundle.graph.digest, digestProjectDependencyGraph(keyedBundle.graph));

  // packageJson may also be supplied as raw JSON text; allowlisted parsing is
  // identical to the parsed object form.
  const asJson = clone(observations);
  asJson[1].packageJson = JSON.stringify(asJson[1].packageJson);
  assert.equal(buildProjectGraphBundle(loadSources(path, BASE_SCOPE), asJson, { now: NOW }).graph.digest, bundle.graph.digest);

  // Neither the caller observations nor the sources were mutated.
  assert.equal(JSON.stringify(observations), observationsBefore);
  const sourcesBefore = JSON.stringify(loadSources(path, BASE_SCOPE));
  buildProjectGraphBundle(loadSources(path, BASE_SCOPE), observations, { now: NOW });
  assert.equal(JSON.stringify(loadSources(path, BASE_SCOPE)), sourcesBefore);
  assert.equal(JSON.stringify(observations), observationsBefore);
});

test('impact traverses the shared contract edge over authorized consumers only', (t) => {
  const { path } = newFixture(t);
  const observations = baseObservations();
  const bundle = buildProjectGraphFromSqlite(path, BASE_SCOPE, observations, { now: NOW });
  const apiNodeId = projectGraphContractNodeId(PROJECT_A, 'orders-api');
  const change = {
    apiNodeId,
    kind: 'remove_endpoint',
    symbol: 'DELETE /v1/orders/{id}',
    summary: 'remove one endpoint',
  };

  const impact = assessProjectDependencyGraphChange(bundle.graph, change, { now: NOW });
  assert.equal(impact.apiNodeId, apiNodeId);
  assert.equal(impact.compatibility, 'breaking');
  assert.equal(impact.affectedConsumerCount, 1);
  assert.deepEqual(impact.affectedRepos, [REPO_B]);
  assert.deepEqual(impact.affectedConsumers.map((consumer) => ({
    nodeId: consumer.nodeId,
    kind: consumer.kind,
    name: consumer.name,
    repoId: consumer.repoId,
    direct: consumer.direct,
    depth: consumer.depth,
    path: consumer.path,
    viaEdgeIds: consumer.viaEdgeIds,
    confidence: consumer.confidence,
  })), [{
    nodeId: projectGraphProjectNodeId(PROJECT_B),
    kind: 'project',
    name: 'Billing App',
    repoId: REPO_B,
    direct: true,
    depth: 1,
    path: [projectGraphProjectNodeId(PROJECT_B), apiNodeId],
    viaEdgeIds: [CONSUME_EDGE_ID],
    confidence: 'declared',
  }]);
  assert.equal(impact.mergeGate.decision, 'blocked');
  assert.equal(impact.mergeGate.blocked, true);
  assert.equal(impact.mergeGate.blocksIncompatibleMerge, true);
  assert.ok(impact.mergeGate.reasons.includes('breaking_contract_change'));
  assert.ok(impact.mergeGate.reasons.includes('affected_authorized_consumers'));
  assert.equal(impact.mergeGate.requiresConsumerTests, true);
  assert.equal(impact.mergeGate.requiresCoordinatedRelease, true);
  assert.equal(impact.automatic, false);
  assert.equal(impact.executesActions, false);
  assert.equal(impact.graph.digest, bundle.graph.digest);
  assert.equal(JSON.stringify(impact).includes(PROJECT_HIDDEN), false);
  assert.equal(JSON.stringify(impact).includes(HIDDEN_PROJECT_NAME), false);
  assert.deepEqual(impact.recommendations.consumerTests.map((entry) => entry.consumerId), [projectGraphProjectNodeId(PROJECT_B)]);
  assert.deepEqual(impact.recommendations.consumerTests[0].commands, []);

  const compatible = assessProjectDependencyGraphChange(bundle.graph, {
    apiNodeId, kind: 'add_optional_field', symbol: 'includeTax',
  }, { now: NOW });
  assert.equal(compatible.compatibility, 'compatible');
  assert.equal(compatible.mergeGate.decision, 'allowed');
  assert.equal(compatible.mergeGate.blocked, false);
  assert.ok(compatible.mergeGate.reasons.includes('compatible_contract_change'));

  const unknown = assessProjectDependencyGraphChange(bundle.graph, {
    apiNodeId, kind: 'semantics_unknown_to_adapter',
  }, { now: NOW });
  assert.equal(unknown.compatibility, 'unknown');
  assert.equal(unknown.mergeGate.decision, 'blocked');

  const assessed = assessProjectGraphChangeFromSqlite(path, BASE_SCOPE, observations, change, { now: NOW });
  assert.equal(assessed.schema, PROJECT_GRAPH_ADAPTER_CHANGE_SCHEMA);
  assert.equal(assessed.readOnly, true);
  assert.equal(assessed.graph.digest, bundle.graph.digest);
  assert.deepEqual(assessed.impact, impact);
  assert.equal(Object.isFrozen(assessed), true);
  assert.equal(Object.isFrozen(assessed.impact), true);
  assert.equal(assessed.impact.recommendations.rollback.automatic, false);
});

test('rollback is provider-first and stays unsafe without real pins or a prior revision', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  const apiNodeId = projectGraphContractNodeId(PROJECT_A, 'orders-api');
  const change = { apiNodeId, kind: 'remove_endpoint', symbol: 'DELETE /v1/orders/{id}' };

  const safeBundle = buildProjectGraphBundle(sources, observations, { now: NOW });
  assert.deepEqual(safeBundle.graph.edges.map((edge) => edge.id), [CONSUME_EDGE_ID, DEP_EDGE_A_TESTING, DEP_EDGE_B_IDENTITY].sort());
  const safeImpact = assessProjectDependencyGraphChange(safeBundle.graph, change, { now: NOW });
  const rollback = safeImpact.recommendations.rollback;
  assert.equal(rollback.safe, true);
  assert.equal(rollback.recommended, true);
  assert.equal(rollback.automatic, false);
  assert.equal(rollback.requiresOwnerApproval, true);
  assert.equal(rollback.requiresConsumerTests, true);
  assert.equal(rollback.previousRevision, REV_A);
  assert.deepEqual(rollback.blockers, []);
  assert.deepEqual(rollback.unpinnedEdgeIds, []);
  assert.deepEqual(rollback.pathEdgeIds, [CONSUME_EDGE_ID]);
  assert.deepEqual(rollback.sequenceNodeIds, [apiNodeId, projectGraphProjectNodeId(PROJECT_B)]);
  assert.deepEqual(rollback.steps.map((step) => step.action), [
    'restore_provider_revision',
    'rerun_consumer_contract_tests',
    'restore_consumer_revision',
    'revalidate_graph',
  ]);
  assert.equal(rollback.steps[0].nodeId, apiNodeId);
  assert.equal(rollback.steps[0].revision, REV_A);
  assert.equal(rollback.steps[2].nodeId, projectGraphProjectNodeId(PROJECT_B));

  // Consumer observation with the pinned revision removed: the contract node
  // revision still exists but the edge is unpinned, so rollback is not safe.
  const unpinned = clone(observations);
  delete unpinned[1].consumes[0].revision;
  const unpinnedBundle = buildProjectGraphBundle(sources, unpinned, { now: NOW });
  const unpinnedEdge = edgeById(unpinnedBundle.graph, CONSUME_EDGE_ID);
  assert.equal(unpinnedEdge.pinnedRevision, null);
  assert.ok(unpinnedEdge.staleReasons.includes('revision_unpinned'));
  assert.ok(unpinnedEdge.unknowns.includes('pinned_revision_missing'));
  const unpinnedImpact = assessProjectDependencyGraphChange(unpinnedBundle.graph, change, { now: NOW });
  assert.equal(unpinnedImpact.recommendations.rollback.safe, false);
  assert.equal(unpinnedImpact.recommendations.rollback.recommended, false);
  assert.ok(unpinnedImpact.recommendations.rollback.blockers.includes('unpinned_edges_on_affected_paths'));
  assert.deepEqual(unpinnedImpact.recommendations.rollback.unpinnedEdgeIds, [CONSUME_EDGE_ID]);
  assert.deepEqual(unpinnedImpact.recommendations.rollback.steps.map((step) => step.order), [1, 2, 3, 4]);

  // No previous revision anywhere -> rollback stays a descriptor and is unsafe.
  const noPrevious = clone(observations);
  delete noPrevious[0].previousRevision;
  delete noPrevious[0].contracts[0].previousRevision;
  const noPreviousBundle = buildProjectGraphBundle(sources, noPrevious, { now: NOW });
  const noPreviousImpact = assessProjectDependencyGraphChange(noPreviousBundle.graph, change, { now: NOW });
  assert.equal(noPreviousImpact.recommendations.rollback.safe, false);
  assert.ok(noPreviousImpact.recommendations.rollback.blockers.includes('missing_previous_revision'));
  assert.equal(noPreviousImpact.recommendations.rollback.previousRevision, null);
  assert.equal(noPreviousImpact.recommendations.rollback.automatic, false);

  // Unknown compatibility blocks and makes rollback unsafe even with pins.
  const unknownImpact = assessProjectDependencyGraphChange(safeBundle.graph, {
    apiNodeId, kind: 'unclassified_semantics',
  }, { now: NOW });
  assert.equal(unknownImpact.compatibility, 'unknown');
  assert.equal(unknownImpact.recommendations.rollback.safe, false);
  assert.ok(unknownImpact.recommendations.rollback.blockers.includes('unknown_compatibility_requires_review'));
});

test('staleness and confidence follow the injected clock, never an ambient one', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();

  const fresh = buildProjectGraphBundle(sources, observations, { now: NOW });
  assert.equal(edgeById(fresh.graph, CONSUME_EDGE_ID).stale, false);
  assert.equal(nodeById(fresh.graph, projectGraphContractNodeId(PROJECT_A, 'orders-api')).stale, false);
  assert.equal(nodeById(fresh.graph, `workspace:${WS_A}`).stale, true);
  assert.deepEqual(nodeById(fresh.graph, `workspace:${WS_A}`).staleReasons, ['never_validated']);
  assert.equal(nodeById(fresh.graph, `workspace:${WS_A}`).lastValidatedAt, null);

  // Same data, injected clock far in the future -> validation_expired.
  const old = buildProjectGraphBundle(sources, observations, { now: NOW + 40 * DAY });
  const oldEdge = edgeById(old.graph, CONSUME_EDGE_ID);
  assert.equal(oldEdge.stale, true);
  assert.ok(oldEdge.staleReasons.includes('validation_expired'));
  assert.equal(nodeById(old.graph, projectGraphContractNodeId(PROJECT_A, 'orders-api')).stale, true);
  assert.equal(fresh.graph.edges.find((edge) => edge.id === CONSUME_EDGE_ID).staleReasons.includes('validation_expired'), false);

  // A clock function is accepted (the core option passes through unchanged).
  let clockCalls = 0;
  const viaClock = buildProjectGraphBundle(sources, observations, { clock: () => { clockCalls += 1; return NOW; } });
  assert.equal(viaClock.graph.generatedAt, new Date(NOW).toISOString());
  assert.equal(clockCalls, 1);

  // Policy passes through: staleAfterDays=0 expires a two-hour-old observation.
  const zeroWindow = buildProjectGraphBundle(sources, observations, { now: NOW, staleAfterDays: 0 });
  assert.ok(edgeById(zeroWindow.graph, CONSUME_EDGE_ID).staleReasons.includes('validation_expired'));

  // Missing clock is a core error (no wall-clock fallback).
  assert.throws(
    () => buildProjectGraphBundle(sources, observations, {}),
    (error) => error instanceof ProjectDependencyGraphError && error.code === 'missing_clock',
  );
  assert.throws(
    () => buildProjectGraphFromSqlite(path, BASE_SCOPE, observations, {}),
    (error) => error.code === 'missing_clock',
  );

  // No observation timestamps: edges/nodes stay undated and stale, unknowns say so.
  const undated = clone(observations);
  delete undated[0].observedAt;
  delete undated[0].contracts[0].observedAt;
  delete undated[1].observedAt;
  delete undated[1].consumes[0].observedAt;
  const undatedBundle = buildProjectGraphBundle(sources, undated, { now: NOW });
  const undatedEdge = edgeById(undatedBundle.graph, CONSUME_EDGE_ID);
  assert.equal(undatedEdge.lastValidatedAt, null);
  assert.equal(undatedEdge.stale, true);
  assert.ok(undatedEdge.staleReasons.includes('never_validated'));
  assert.ok(undatedEdge.unknowns.includes('validation_missing'));
  assert.equal(undatedEdge.pinnedRevision, REV_B);
  assert.deepEqual(undatedEdge.staleReasons, ['never_validated']);
  assert.equal(nodeById(undatedBundle.graph, projectGraphContractNodeId(PROJECT_A, 'orders-api')).lastValidatedAt, null);
  assert.equal(nodeById(undatedBundle.graph, projectGraphContractNodeId(PROJECT_A, 'orders-api')).stale, true);

  // Future timestamps are flagged rather than trusted.
  const future = clone(observations);
  future[0].observedAt = FUTURE;
  future[0].contracts[0].observedAt = FUTURE;
  future[1].observedAt = FUTURE;
  future[1].consumes[0].observedAt = FUTURE;
  const futureBundle = buildProjectGraphBundle(sources, future, { now: NOW });
  assert.ok(edgeById(futureBundle.graph, CONSUME_EDGE_ID).staleReasons.includes('validation_in_future'));

  // Confidence is never upgraded: all adapter edges are declared.
  assert.deepEqual(fresh.graph.summary.confidence, { pinned: 0, declared: 3, inferred: 0, unknown: 0 });
  assert.equal(fresh.graph.edges.every((edge) => edge.confidence === 'declared'), true);
  assert.equal(edgeById(fresh.graph, DEP_EDGE_B_IDENTITY).pinnedRevision, null);
});

test('a missing, invalid or nameless manifest is an explicit unknown and invents no edges', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  const onlyA = observations.filter((observation) => observation.projectId === PROJECT_A);

  const noObservation = buildProjectGraphBundle(sources, onlyA, { now: NOW });
  assert.deepEqual(nodeById(noObservation.graph, projectGraphProjectNodeId(PROJECT_B)).unknowns, [PROJECT_GRAPH_ADAPTER_UNKNOWNS.manifestMissing]);
  assert.equal(nodeById(noObservation.graph, `manifest:${PROJECT_B}:package.json`), undefined);
  assert.equal(noObservation.graph.edges.some((edge) => edge.from === projectGraphProjectNodeId(PROJECT_B)), false);
  assert.equal(noObservation.provenance.observations.projectsWithoutObservation, 1);
  assert.equal(noObservation.graph.summary.edgeCount, 1);

  // An authorized observation with no packageJson at all: still unknown, no edges.
  const missingByObservation = clone(observations);
  missingByObservation[1] = { projectId: PROJECT_B, observedAt: RECENT };
  const missingBundle = buildProjectGraphBundle(sources, missingByObservation, { now: NOW });
  assert.deepEqual(nodeById(missingBundle.graph, projectGraphProjectNodeId(PROJECT_B)).unknowns, [PROJECT_GRAPH_ADAPTER_UNKNOWNS.manifestMissing]);
  assert.equal(missingBundle.provenance.observations.missingManifest, 1);
  assert.equal(missingBundle.provenance.observations.projectsWithoutObservation, 0);
  assert.equal(missingBundle.graph.edges.some((edge) => edge.from === projectGraphProjectNodeId(PROJECT_B)), false);

  // Invalid JSON text.
  const invalid = clone(observations);
  invalid[1] = { projectId: PROJECT_B, packageJson: '{ definitely not json', observedAt: RECENT };
  const invalidBundle = buildProjectGraphBundle(sources, invalid, { now: NOW });
  assert.deepEqual(nodeById(invalidBundle.graph, projectGraphProjectNodeId(PROJECT_B)).unknowns, [PROJECT_GRAPH_ADAPTER_UNKNOWNS.manifestInvalid]);
  assert.equal(invalidBundle.provenance.observations.invalidManifest, 1);
  assert.equal(nodeById(invalidBundle.graph, `manifest:${PROJECT_B}:package.json`), undefined);
  assert.equal(invalidBundle.graph.edges.some((edge) => edge.from === projectGraphProjectNodeId(PROJECT_B)), false);

  // Valid JSON object but no package name: package_name_missing on the project
  // and manifest nodes; observed dependency names may still create edges.
  const nameless = clone(observations);
  nameless[1] = {
    projectId: PROJECT_B,
    packageJson: { version: '1.0.0', dependencies: { leftpad: '^1.0.0' } },
    observedAt: RECENT,
  };
  const namelessBundle = buildProjectGraphBundle(sources, nameless, { now: NOW });
  const projectNode = nodeById(namelessBundle.graph, projectGraphProjectNodeId(PROJECT_B));
  assert.deepEqual(projectNode.unknowns, [PROJECT_GRAPH_ADAPTER_UNKNOWNS.packageNameMissing]);
  assert.deepEqual(nodeById(namelessBundle.graph, `manifest:${PROJECT_B}:package.json`).unknowns, [PROJECT_GRAPH_ADAPTER_UNKNOWNS.packageNameMissing]);
  assert.equal(namelessBundle.provenance.omitted.packageNameMissing, 1);
  assert.equal(nodeById(namelessBundle.graph, `package:${PROJECT_B}:@acme/billing`), undefined);
  const leftpadEdge = edgeById(namelessBundle.graph, `dependency:${PROJECT_B}:leftpad`);
  assert.equal(leftpadEdge.to, `package:${PROJECT_B}:leftpad`);
  assert.ok(leftpadEdge.unknowns.includes(PROJECT_GRAPH_ADAPTER_UNKNOWNS.externalPackage));

  // Other authorized project (A) is unaffected.
  assert.equal(namelessBundle.graph.summary.edgeCount, 2);
  assert.ok(namelessBundle.graph.edges.some((edge) => edge.id === DEP_EDGE_A_TESTING));
});

test('authorization happens before observation content is read', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  const baselineDigest = buildProjectGraphBundle(sources, observations, { now: NOW }).graph.digest;

  const hostile = { projectId: PROJECT_HIDDEN };
  for (const key of ['packageJson', 'contracts', 'consumes', 'observedAt', 'revision', 'previousRevision']) {
    Object.defineProperty(hostile, key, {
      enumerable: true,
      get() { throw new Error(`unauthorized observation content was read: ${key}`); },
    });
  }
  const withHostile = [hostile, ...observations];
  const hostileDigest = buildProjectGraphBundle(sources, withHostile, { now: NOW }).graph.digest;
  assert.equal(hostileDigest, baselineDigest);

  // Keyed form: an unauthorized key's value getter is never invoked either.
  const keyed = {};
  for (const observation of observations) keyed[observation.projectId] = observation;
  Object.defineProperty(keyed, PROJECT_RESTRICTED, {
    enumerable: true,
    get() { throw new Error('unauthorized keyed observation content was read'); },
  });
  const keyedResult = mapProjectGraphInput(sources, keyed);
  assert.equal(keyedResult.provenance.observations.excluded, 2);

  // Duplicate unauthorized observations are simply excluded; not a duplicate error.
  const duplicated = [...observations, clone(observations[2]), clone(observations[2])];
  const dupResult = mapProjectGraphInput(sources, duplicated);
  assert.equal(dupResult.provenance.observations.excluded, 4);
  assert.equal(dupResult.provenance.observations.authorized, 2);

  // A forged observation for an authorized project with an invalid field still
  // fails (content for authorized projects is validated), while the same content
  // on an unauthorized project is ignored before validation.
  const authorizedBad = [...observations, { projectId: PROJECT_A, packageJson: { name: {} } }];
  assert.throws(() => mapProjectGraphInput(sources, authorizedBad), adapterErrorCode('project_graph/duplicate_observation'));
});

test('content-free output: labels are redacted and DB/observation free text never leaks', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  const mapped = mapProjectGraphInput(sources, observations);
  const bundle = buildProjectGraphBundle(sources, observations, { now: NOW });

  const serialized = [
    JSON.stringify(sources),
    JSON.stringify(mapped),
    JSON.stringify(bundle),
    JSON.stringify(bundle.graph.nodes),
    JSON.stringify(bundle.graph.edges),
  ].join('\n');

  for (const forbidden of [
    'ghp_w383SyntheticTokenABCDEFGH',
    'ghp_w383ContractTokenABCDEFGH',
    PROJECT_DESCRIPTION_SENTINEL,
    PROJECT_PRODUCT_SENTINEL,
    PROJECT_DOMAIN_SENTINEL,
    'W383_PROJECT_REPO_PATH_SENTINEL',
    'W383_REPO_LOCAL_PATH_SENTINEL',
    'w383-pass',
    'example.invalid',
    MANIFEST_SCRIPT_SENTINEL,
    OBSERVATION_SENTINEL,
    CONTRACT_DESCRIPTION_SENTINEL,
    PROJECT_HIDDEN,
    PROJECT_RESTRICTED,
    HIDDEN_PROJECT_NAME,
    HIDDEN_WORKSPACE_NAME,
    RESTRICTED_PROJECT_NAME,
  ]) {
    assert.equal(serialized.includes(forbidden), false, `adapter output must not contain ${forbidden}`);
  }
  assert.ok(serialized.includes('[REDACTED]'));
  assert.ok(serialized.includes('Identity API [REDACTED]'));
  assert.ok(serialized.includes('Orders API [REDACTED]'));
  assert.equal(serialized.includes('postinstall'), false);
  assert.equal(serialized.includes('"env"'), false);
  assert.equal(serialized.includes('"scripts"'), false);

  // Only fixed provenance tokens and counter numbers survive omission.
  const contractNode = nodeById(bundle.graph, projectGraphContractNodeId(PROJECT_A, 'orders-api'));
  assert.equal(contractNode.name, 'Orders API [REDACTED]');
  assert.equal('description' in contractNode, false);
  const projectNode = nodeById(bundle.graph, projectGraphProjectNodeId(PROJECT_A));
  assert.equal('description' in projectNode, false);
  assert.equal('url' in projectNode, false);
  assert.equal('localPath' in projectNode, false);

  // Redaction is bounded: absurdly long labels are capped.
  const long = baseObservations();
  long[0].contracts[0].name = `${'A'.repeat(500)}`;
  const longBundle = buildProjectGraphBundle(sources, long, { now: NOW });
  const longNode = nodeById(longBundle.graph, projectGraphContractNodeId(PROJECT_A, 'orders-api'));
  assert.ok(longNode.name.length <= 161);
});

test('read-only SQLite: SELECT-only statements, unchanged bytes and no sidecar files', (t) => {
  const { dir, path } = newFixture(t);
  const beforeHash = createHash('sha256').update(readFileSync(path)).digest('hex');
  const beforeFiles = readdirSync(dir).sort();
  const beforeSize = readFileSync(path).length;

  const db = new DatabaseSync(path, { readOnly: true });
  const statements = [];
  try {
    const spy = {
      prepare(sql) {
        statements.push(sql);
        assert.match(sql.trim(), /^SELECT\b/i);
        return db.prepare(sql);
      },
    };
    const sources = loadProjectGraphSources(spy, BASE_SCOPE);
    assert.equal(sources.schema, PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA);
  } finally {
    db.close();
  }
  assert.ok(statements.length >= 6);
  const allSql = statements.join('\n').toLowerCase();
  for (const forbidden of ['insert ', 'update ', 'delete ', 'create ', 'alter ', 'drop ', 'pragma ']) {
    assert.equal(allSql.includes(forbidden), false, `loader must not prepare ${forbidden}`);
  }
  for (const forbiddenColumn of ['description', 'repo_url', 'repo_path', 'local_path', 'prompt_text', 'secret', 'email']) {
    assert.equal(allSql.includes(forbiddenColumn), false, `loader must not select ${forbiddenColumn}`);
  }
  assert.equal(/\burl\b/.test(allSql), false, 'loader must not select repositories.url');

  const observations = baseObservations();
  const first = buildProjectGraphFromSqlite(path, BASE_SCOPE, observations, { now: NOW });
  const second = buildProjectGraphFromSqlite(path, BASE_SCOPE, observations, { now: NOW });
  assert.equal(first.graph.digest, second.graph.digest);
  assert.equal(first.graph.digest, digestProjectDependencyGraph(first.graph));
  const assessed = assessProjectGraphChangeFromSqlite(path, BASE_SCOPE, observations, {
    apiNodeId: projectGraphContractNodeId(PROJECT_A, 'orders-api'),
    kind: 'remove_endpoint',
  }, { now: NOW });
  assert.equal(assessed.graph.digest, first.graph.digest);

  const afterHash = createHash('sha256').update(readFileSync(path)).digest('hex');
  assert.equal(afterHash, beforeHash, 'SQLite bytes must be unchanged');
  assert.equal(readFileSync(path).length, beforeSize);
  assert.deepEqual(readdirSync(dir).sort(), beforeFiles, 'no journal/WAL/shm sidecar file may be left behind');

  const modeDb = new DatabaseSync(path, { readOnly: true });
  try {
    const mode = modeDb.prepare('PRAGMA journal_mode').get();
    assert.equal(String(mode.journal_mode).toLowerCase(), 'delete');
  } finally {
    modeDb.close();
  }
});

test('invalid databases, sources and observations fail closed with adapter error codes', (t) => {
  const { dir, path } = newFixture(t);

  assert.throws(() => loadProjectGraphSources(null, BASE_SCOPE), adapterErrorCode('project_graph/invalid_db'));
  assert.throws(
    () => buildProjectGraphFromSqlite('', BASE_SCOPE, [], { now: NOW }),
    adapterErrorCode('project_graph/invalid_db_path'),
  );
  assert.throws(
    () => buildProjectGraphFromSqlite(join(dir, 'does-not-exist.db'), BASE_SCOPE, [], { now: NOW }),
    adapterErrorCode('project_graph/sqlite_open_failed'),
  );
  const empty = new DatabaseSync(':memory:');
  try {
    assert.throws(() => loadProjectGraphSources(empty, BASE_SCOPE), adapterErrorCode('project_graph/sqlite_read_failed'));
  } finally {
    empty.close();
  }

  const sources = loadSources(path, BASE_SCOPE);
  assert.throws(() => mapProjectGraphInput(null, []), adapterErrorCode('project_graph/invalid_sources'));
  assert.throws(() => mapProjectGraphInput({}, []), adapterErrorCode('project_graph/invalid_sources'));
  assert.throws(() => mapProjectGraphInput(sources, 42), adapterErrorCode('project_graph/invalid_observations'));
  assert.throws(() => mapProjectGraphInput(sources, 'nope'), adapterErrorCode('project_graph/invalid_observations'));

  const duplicate = [...baseObservations(), clone(baseObservations()[0])];
  assert.throws(() => mapProjectGraphInput(sources, duplicate), adapterErrorCode('project_graph/duplicate_observation'));

  const wrongKey = baseObservations();
  const keyed = {};
  for (const observation of wrongKey) keyed[observation.projectId] = observation;
  keyed[PROJECT_A] = { ...keyed[PROJECT_A], projectId: PROJECT_B };
  assert.throws(() => mapProjectGraphInput(sources, keyed), adapterErrorCode('project_graph/invalid_observation'));

  const nonObjectValue = baseObservations();
  const keyedBad = {};
  for (const observation of nonObjectValue) keyedBad[observation.projectId] = observation;
  keyedBad[PROJECT_A] = 'not-an-object';
  assert.throws(() => mapProjectGraphInput(sources, keyedBad), adapterErrorCode('project_graph/invalid_observation'));

  const duplicateContract = baseObservations();
  duplicateContract[0].contracts.push(clone(duplicateContract[0].contracts[0]));
  assert.throws(
    () => mapProjectGraphInput(sources, duplicateContract),
    adapterErrorCode('project_graph/duplicate_contract'),
  );
});

test('malformed observations are omitted with counters and raw values are never copied', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  observations[0].packageJson.version = 'not a version';
  observations[0].packageJson.dependencies = {
    'Bad Name!': '^1.0.0',
    'safe-ok': '^1.0.0',
    'numeric-spec': 123,
    'ghp_w383UnsafeDependencyTokenABCDEFGH': '^1.0.0',
  };
  observations[0].contracts.push({ key: 'bad key!', kind: 'api_spec' });
  observations[0].contracts.push({ key: 'sql-contract', kind: 'graphql' });
  observations[0].consumes = [
    { ownerProjectId: PROJECT_B, contractKey: 'missing-contract' },
    'not-an-object',
  ];

  const bundle = buildProjectGraphBundle(sources, observations, { now: NOW });
  assert.deepEqual({
    dependencyNames: bundle.provenance.omitted.dependencyNames,
    dependencyEntries: bundle.provenance.omitted.dependencyEntries,
    packageVersions: bundle.provenance.omitted.packageVersions,
    contracts: bundle.provenance.omitted.contracts,
    consumptions: bundle.provenance.omitted.consumptions,
    unresolvedConsumptions: bundle.provenance.omitted.unresolvedConsumptions,
  }, {
    dependencyNames: 2,
    dependencyEntries: 1,
    packageVersions: 1,
    contracts: 2,
    consumptions: 1,
    unresolvedConsumptions: 1,
  });
  assert.ok(edgeById(bundle.graph, `dependency:${PROJECT_A}:safe-ok`));
  assert.equal(edgeById(bundle.graph, `dependency:${PROJECT_A}:numeric-spec`), undefined);
  assert.equal(bundle.graph.nodes.some((node) => node.kind === 'api_spec' && node.id.endsWith('bad key!')), false);
  const serialized = JSON.stringify(bundle);
  for (const forbidden of ['Bad Name!', 'numeric-spec', 'ghp_w383UnsafeDependencyTokenABCDEFGH', 'sql-contract', 'graphql', 'missing-contract', 'not a version']) {
    assert.equal(serialized.includes(forbidden), false, `omitted raw value leaked: ${forbidden}`);
  }
  assert.ok(bundle.provenance.notes.some((note) => note.includes('omitted and counted')));
  assert.equal(bundle.graph.summary.edgeCount, 4);
});

test('duplicate dependency sections collapse deterministically; contract kinds map to edge kinds', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  observations[0].packageJson.dependencies['@acme/testing'] = '^1.0.0'; // also in devDependencies

  const bundle = buildProjectGraphBundle(sources, observations, { now: NOW });
  assert.equal(bundle.provenance.omitted.duplicateDependencyDeclarations, 1);
  const testingEdge = edgeById(bundle.graph, DEP_EDGE_A_TESTING);
  assert.deepEqual(testingEdge.source, { kind: 'package_json', ref: 'package.json#dependencies' });
  assert.deepEqual(testingEdge.unknowns, ['external_package', 'pinned_revision_missing']);
  assert.equal(testingEdge.unknowns.includes('dev_dependency'), false);
  assert.equal(testingEdge.lastValidatedAt, RECENT);
  assert.equal(bundle.graph.edges.filter((edge) => edge.id === DEP_EDGE_A_TESTING).length, 1);

  // A duplicate that is identical collapses; a conflicting one fails closed.
  const identical = baseObservations();
  identical[1].consumes.push(clone(identical[1].consumes[0]));
  const identicalBundle = buildProjectGraphBundle(sources, identical, { now: NOW });
  assert.equal(identicalBundle.graph.edges.filter((edge) => edge.id === CONSUME_EDGE_ID).length, 1);
  assert.equal(identicalBundle.provenance.omitted.conflictingConsumptions, 0);

  const conflicting = baseObservations();
  conflicting[1].consumes.push({ ownerProjectId: PROJECT_A, contractKey: 'orders-api', revision: REV_A, observedAt: RECENT });
  assert.throws(
    () => buildProjectGraphBundle(sources, conflicting, { now: NOW }),
    adapterErrorCode('project_graph/conflicting_contract_consumption'),
  );

  // event -> consumes_event, schema -> uses_schema.
  const extraKinds = baseObservations();
  extraKinds[0].contracts.push({ key: 'order-created', kind: 'event', name: 'Order created' });
  extraKinds[0].contracts.push({ key: 'order-schema', kind: 'schema', name: 'Order schema' });
  extraKinds[1].consumes.push({ ownerProjectId: PROJECT_A, contractKey: 'order-created' });
  extraKinds[1].consumes.push({ ownerProjectId: PROJECT_A, contractKey: 'order-schema' });
  const kindsBundle = buildProjectGraphBundle(sources, extraKinds, { now: NOW });
  const eventEdge = kindsBundle.graph.edges.find((edge) => edge.to === projectGraphContractNodeId(PROJECT_A, 'order-created'));
  const schemaEdge = kindsBundle.graph.edges.find((edge) => edge.to === projectGraphContractNodeId(PROJECT_A, 'order-schema'));
  assert.equal(eventEdge.kind, 'consumes_event');
  assert.equal(schemaEdge.kind, 'uses_schema');
  assert.equal(eventEdge.pinnedRevision, null);
  assert.ok(eventEdge.staleReasons.includes('revision_unpinned'));
});

test('contract consumptions that do not resolve to an authorized declaration create no edge', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, BASE_SCOPE);
  const observations = baseObservations();
  observations[1].consumes = [
    { ownerProjectId: PROJECT_HIDDEN, contractKey: 'hidden-api' },
    { ownerProjectId: PROJECT_A, contractKey: 'no-such-contract' },
    { ownerProjectId: PROJECT_RESTRICTED, contractKey: 'orders-api' },
  ];
  const bundle = buildProjectGraphBundle(sources, observations, { now: NOW });
  assert.equal(bundle.provenance.omitted.unresolvedConsumptions, 3);
  assert.equal(bundle.graph.edges.some((edge) => edge.kind.startsWith('consumes_')), false);
  assert.equal(bundle.graph.nodes.some((node) => node.id.includes(PROJECT_HIDDEN) || node.id.includes(PROJECT_RESTRICTED)), false);
  assert.equal(bundle.graph.summary.edgeCount, 2);
  const serialized = JSON.stringify(bundle);
  for (const forbidden of ['hidden-api', 'no-such-contract', PROJECT_HIDDEN, PROJECT_RESTRICTED]) {
    assert.equal(serialized.includes(forbidden), false);
  }
});

test('ambiguous package names use per-consumer nodes with an honest unknown token', (t) => {
  const { path } = newFixture(t);
  const sources = loadSources(path, { authorizedProjectIds: [PROJECT_A, PROJECT_B, PROJECT_HIDDEN] });
  const observations = baseObservations();
  observations[2].packageJson.name = '@acme/identity'; // same package name as project A

  const bundle = buildProjectGraphBundle(sources, observations, { now: NOW });
  assert.equal(bundle.provenance.omitted.ambiguousPackageNames, 1);
  assert.equal(nodeById(bundle.graph, 'package:@acme/identity'), undefined);
  assert.ok(nodeById(bundle.graph, `package:${PROJECT_A}:@acme/identity`));
  assert.ok(nodeById(bundle.graph, `package:${PROJECT_HIDDEN}:@acme/identity`));

  const edge = edgeById(bundle.graph, DEP_EDGE_B_IDENTITY);
  assert.equal(edge.to, `package:${PROJECT_B}:@acme/identity`);
  assert.ok(edge.unknowns.includes(PROJECT_GRAPH_ADAPTER_UNKNOWNS.ambiguousPackageName));
  assert.ok(bundle.provenance.notes.some((note) => note.includes('ambiguous_package_name')));
});

test('adapter source purity: no ambient clock, randomness, filesystem or network access', () => {
  const source = readFileSync(new URL('../src/projectGraphAdapter.js', import.meta.url), 'utf8');
  for (const forbidden of [
    'Date.now',
    'new Date()',
    'Math.random',
    'process.',
    'setTimeout',
    'setInterval',
    'setImmediate',
    'fetch(',
    'node:fs',
    'node:net',
    'node:http',
    'node:https',
    'node:dgram',
    'node:tls',
    'node:child_process',
    'require(',
  ]) {
    assert.equal(source.includes(forbidden), false, `adapter source must not contain ${forbidden}`);
  }
  // Allowed imports only: node:sqlite for the read-only loader + pure cores.
  const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const modules = [...codeOnly.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(modules, [
    'node:sqlite',
    '../../../packages/shall-product/src/projectDependencyGraph.js',
    '../../../packages/shall-product/src/projectHealth.js',
  ]);
  // Only the six exported entry points / helpers are public.
  for (const name of [
    'loadProjectGraphSources',
    'mapProjectGraphInput',
    'buildProjectGraphBundle',
    'assessProjectGraphChangeBundle',
    'buildProjectGraphFromSqlite',
    'assessProjectGraphChangeFromSqlite',
  ]) {
    assert.ok(source.includes(`export function ${name}`), `expected export ${name}`);
  }
  const flags = PROJECT_GRAPH_ADAPTER_LIMITATIONS.join('\n');
  assert.ok(flags.includes('read-only'));
  assert.ok(flags.includes('caller-supplied'));
  assert.ok(flags.includes('never reads the wall clock'));
  assert.equal(Object.isFrozen(PROJECT_GRAPH_ADAPTER_LIMITATIONS), true);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,
  PROJECT_DEPENDENCY_GRAPH_CHANGE_SCHEMA,
  PROJECT_DEPENDENCY_GRAPH_VERSION,
  PROJECT_GRAPH_NODE_KINDS,
  PROJECT_GRAPH_EDGE_KINDS,
  PROJECT_GRAPH_CONFIDENCE_LEVELS,
  PROJECT_GRAPH_CONFIDENCE_RANK,
  PROJECT_GRAPH_EDGE_CORRECTION_FIELDS,
  DEFAULT_PROJECT_GRAPH_POLICY,
  PROJECT_GRAPH_ACCESS,
  ProjectDependencyGraphError,
  buildProjectDependencyGraph,
  digestProjectDependencyGraph,
  assessProjectDependencyGraphChange,
  searchProjectDependencyGraph,
  correctProjectDependencyGraphEdge,
} from '../src/projectDependencyGraph.js';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - DAY).toISOString();
const STALE = new Date(NOW - 40 * DAY).toISOString();
const FUTURE = new Date(NOW + DAY).toISOString();
const LATER = NOW + 31 * DAY;

const AUTHORIZED_REPOS = ['repo-identity', 'repo-billing', 'repo-profile', 'repo-gateway', 'repo-web'];

function fixtureNodes() {
  return [
    { id: 'repo-identity', kind: 'repository', name: 'Identity Repository', owner: 'platform-team', lastValidatedAt: RECENT },
    { id: 'repo-billing', kind: 'repository', name: 'Billing Repository', owner: 'billing-team', lastValidatedAt: RECENT },
    { id: 'repo-profile', kind: 'repository', name: 'Profile Repository', lastValidatedAt: RECENT },
    { id: 'repo-gateway', kind: 'repository', name: 'Gateway Repository', lastValidatedAt: RECENT },
    { id: 'repo-web', kind: 'repository', name: 'Web Repository', lastValidatedAt: RECENT },
    {
      id: 'api-identity',
      kind: 'api_spec',
      repoId: 'repo-identity',
      name: 'Synthetic Identity API',
      path: 'contracts/identity.openapi.yaml',
      version: '2.0.0',
      revision: 'v2',
      previousRevision: 'v1',
      owner: 'identity-team',
      testCommands: ['npm test -- identity-contract'],
      lastValidatedAt: RECENT,
    },
    {
      id: 'billing-manifest',
      kind: 'manifest',
      repoId: 'repo-billing',
      name: 'Billing Service Manifest',
      path: 'packages/billing/package.json',
      version: '1.4.0',
      revision: 'b1',
      owner: 'billing-team',
      team: 'commerce',
      testCommands: ['npm test -w billing'],
      lastValidatedAt: RECENT,
    },
    { id: 'profile-manifest', kind: 'manifest', repoId: 'repo-profile', name: 'Profile Service Manifest', path: 'packages/profile/package.json', version: '1.2.0', revision: 'p1', lastValidatedAt: RECENT },
    { id: 'gateway-manifest', kind: 'manifest', repoId: 'repo-gateway', name: 'Gateway Service Manifest', path: 'packages/gateway/package.json', version: '1.1.0', revision: 'g1', lastValidatedAt: RECENT },
    { id: 'web-manifest', kind: 'manifest', repoId: 'repo-web', name: 'Web Client Manifest', path: 'apps/web/package.json', version: '1.0.0', revision: 'w1', lastValidatedAt: RECENT },
    // Restricted / out-of-scope records that must never surface in output.
    { id: 'repo-clinic', kind: 'repository', name: 'Restricted Clinic Repository', owner: 'platform-team', lastValidatedAt: RECENT },
    { id: 'clinic-manifest', kind: 'manifest', repoId: 'repo-clinic', name: 'Clinic Identity Consumer', path: 'clinic/package.json', revision: 'cl1', owner: 'platform-team', testCommands: ['npm test -- clinic'], lastValidatedAt: RECENT },
    { id: 'api-clinic', kind: 'api_spec', repoId: 'repo-clinic', name: 'Clinic Confidential API', revision: 'cl2', owner: 'platform-team', lastValidatedAt: RECENT },
  ];
}

function fixtureEdges() {
  return [
    { id: 'e-billing-api', from: 'billing-manifest', to: 'api-identity', kind: 'consumes_api', source: { kind: 'manifest', ref: 'packages/billing/package.json#dependencies' }, confidence: 'pinned', pinnedRevision: 'v2', lastValidatedAt: RECENT },
    { id: 'e-profile-api', from: 'profile-manifest', to: 'api-identity', kind: 'consumes_api', source: { kind: 'manifest', ref: 'packages/profile/package.json#dependencies' }, confidence: 'pinned', pinnedRevision: 'v2', lastValidatedAt: RECENT },
    { id: 'e-gateway-billing', from: 'gateway-manifest', to: 'billing-manifest', kind: 'imports', source: { kind: 'code', ref: 'packages/gateway/src/billing-client.js' }, confidence: 'declared', pinnedRevision: 'b1', lastValidatedAt: RECENT },
    { id: 'e-web-gateway', from: 'web-manifest', to: 'gateway-manifest', kind: 'depends_on', source: { kind: 'manifest', ref: 'apps/web/package.json' }, confidence: 'inferred', pinnedRevision: 'g1', lastValidatedAt: RECENT },
    { id: 'e-clinic-api', from: 'clinic-manifest', to: 'api-identity', kind: 'consumes_api', source: { kind: 'manifest', ref: 'clinic/package.json' }, confidence: 'pinned', pinnedRevision: 'v2', lastValidatedAt: RECENT },
    { id: 'e-billing-clinic', from: 'billing-manifest', to: 'api-clinic', kind: 'consumes_api', source: { kind: 'manifest', ref: 'packages/billing/package.json' }, confidence: 'inferred', pinnedRevision: 'cl2', lastValidatedAt: RECENT },
  ];
}

function fixtureInput(scopeOverrides = {}) {
  return {
    scope: {
      authorizedRepoIds: [...AUTHORIZED_REPOS],
      restrictedRepoIds: ['repo-clinic'],
      ...scopeOverrides,
    },
    nodes: fixtureNodes(),
    edges: fixtureEdges(),
  };
}

function buildFixture(options = {}) {
  return buildProjectDependencyGraph(fixtureInput(), { now: NOW, ...options });
}

function assertGraphError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ProjectDependencyGraphError, `expected ProjectDependencyGraphError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  });
}

function miniEdge(overrides = {}) {
  return {
    id: 'e1',
    from: 'consumer',
    to: 'api',
    kind: 'depends_on',
    source: { kind: 'manifest', ref: 'package.json' },
    confidence: 'pinned',
    pinnedRevision: 'r2',
    lastValidatedAt: RECENT,
    ...overrides,
  };
}

function buildMini(edges, options = {}, nodeOverrides = {}) {
  const nodes = [
    { id: 'repo-r', kind: 'repository', name: 'Mini Repo', lastValidatedAt: RECENT },
    { id: 'api', kind: 'api_spec', repoId: 'repo-r', name: 'Mini API', revision: 'r2', previousRevision: 'r1', lastValidatedAt: RECENT },
    { id: 'consumer', kind: 'manifest', repoId: 'repo-r', name: 'Mini Consumer', revision: 'c1', lastValidatedAt: RECENT },
    ...(nodeOverrides.extraNodes ?? []),
  ];
  return buildProjectDependencyGraph(
    { scope: { authorizedRepoIds: ['repo-r'] }, nodes, edges },
    { now: NOW, ...options },
  );
}

function cycleInput() {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  return {
    scope: { authorizedRepoIds: ['repo-r'] },
    nodes: [
      { id: 'repo-r', kind: 'repository', name: 'Cycle Repository', lastValidatedAt: RECENT },
      ...ids.map((id) => ({ id, kind: 'shared_package', repoId: 'repo-r', name: `Package ${id}`, lastValidatedAt: RECENT })),
    ],
    edges: [
      { id: 'e-a-b', from: 'a', to: 'b', kind: 'depends_on', source: { kind: 'manifest', ref: 'a/package.json' }, confidence: 'declared', pinnedRevision: null, lastValidatedAt: RECENT },
      { id: 'e-b-c', from: 'b', to: 'c', kind: 'depends_on', source: { kind: 'manifest', ref: 'b/package.json' }, confidence: 'declared', pinnedRevision: null, lastValidatedAt: RECENT },
      { id: 'e-c-a', from: 'c', to: 'a', kind: 'depends_on', source: { kind: 'manifest', ref: 'c/package.json' }, confidence: 'declared', pinnedRevision: null, lastValidatedAt: RECENT },
      { id: 'e-d-d', from: 'd', to: 'd', kind: 'depends_on', source: { kind: 'code', ref: 'd/self.js' }, confidence: 'inferred', pinnedRevision: null, lastValidatedAt: RECENT },
      { id: 'e-e-a', from: 'e', to: 'a', kind: 'depends_on', source: { kind: 'code', ref: 'e/index.js' }, confidence: 'declared', pinnedRevision: null, lastValidatedAt: RECENT },
    ],
  };
}

// ---------------------------------------------------------------------------
// Build, determinism, digest
// ---------------------------------------------------------------------------

test('builds a frozen deterministic authorized graph with provenance, ownership and digest', () => {
  const input = fixtureInput();
  const snapshot = JSON.stringify(input);
  const graph = buildProjectDependencyGraph(input, { now: NOW });

  assert.equal(JSON.stringify(input), snapshot, 'build must not mutate its input');
  assert.equal(graph.schema, PROJECT_DEPENDENCY_GRAPH_SCHEMA);
  assert.equal(graph.schema, 'shall.projectDependencyGraph.v1');
  assert.equal(graph.version, PROJECT_DEPENDENCY_GRAPH_VERSION);
  assert.equal(graph.graphRevision, 1);
  assert.equal(graph.generatedAt, NOW_ISO);
  assert.deepEqual(graph.policy, { staleAfterDays: DEFAULT_PROJECT_GRAPH_POLICY.staleAfterDays });
  assert.match(graph.digest, /^[0-9a-f]{64}$/);
  assert.equal(graph.digest, digestProjectDependencyGraph(graph));

  assert.deepEqual(graph.nodes.map((node) => node.id), [
    'api-identity',
    'billing-manifest',
    'gateway-manifest',
    'profile-manifest',
    'repo-billing',
    'repo-gateway',
    'repo-identity',
    'repo-profile',
    'repo-web',
    'web-manifest',
  ]);
  assert.deepEqual(graph.edges.map((edge) => edge.id), [
    'e-billing-api',
    'e-gateway-billing',
    'e-profile-api',
    'e-web-gateway',
  ]);
  assert.equal(graph.summary.nodeCount, 10);
  assert.equal(graph.summary.edgeCount, 4);
  assert.equal(graph.summary.staleEdgeCount, 0);
  assert.equal(graph.summary.staleNodeCount, 0);
  assert.equal(graph.summary.cycleCount, 0);
  assert.deepEqual(graph.corrections, []);
  assert.equal(graph.summary.opaqueExcludedNodeCount, 3);
  assert.equal(graph.summary.opaqueExcludedEdgeCount, 2);

  for (const edge of graph.edges) {
    assert.equal(typeof edge.source.kind, 'string');
    assert.ok(edge.source.ref === null || typeof edge.source.ref === 'string');
    assert.ok(PROJECT_GRAPH_CONFIDENCE_LEVELS.includes(edge.confidence));
    assert.equal(edge.confidenceRank, PROJECT_GRAPH_CONFIDENCE_RANK[edge.confidence]);
    assert.ok(hasOwnValue(edge, 'pinnedRevision'));
    assert.ok(Array.isArray(edge.unknowns));
    assert.ok(hasOwnValue(edge, 'lastValidatedAt'));
    assert.equal(edge.stale, false);
    assert.deepEqual(edge.staleReasons, []);
    assert.equal(edge.inCycle, false);
  }
  for (const node of graph.nodes) {
    assert.deepEqual(node.visibility, { authorized: true, policy: 'authorized_scope_only' });
    assert.equal(node.inCycle, false);
  }

  assert.ok(Object.isFrozen(graph));
  assert.ok(Object.isFrozen(graph.nodes));
  assert.ok(Object.isFrozen(graph.nodes[0]));
  assert.ok(Object.isFrozen(graph.nodes[0].visibility));
  assert.ok(Object.isFrozen(graph.edges));
  assert.ok(Object.isFrozen(graph.edges[0]));
  assert.ok(Object.isFrozen(graph.edges[0].source));
  assert.ok(Object.isFrozen(graph.cycles));
  assert.ok(Object.isFrozen(graph.summary.nodesByKind));
  assert.ok(Object.isFrozen(graph.ownership.byOwner));

  const again = buildFixture();
  assert.deepEqual(again, graph);

  const reorderedInput = fixtureInput();
  reorderedInput.nodes.reverse();
  reorderedInput.edges.reverse();
  const reordered = buildProjectDependencyGraph(reorderedInput, { now: NOW });
  assert.deepEqual(reordered, graph, 'input ordering must not change the canonical graph');
  assert.equal(reordered.digest, graph.digest);
});

function hasOwnValue(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

// ---------------------------------------------------------------------------
// Authorization / visibility isolation
// ---------------------------------------------------------------------------

test('restricted and out-of-scope repositories are absent, opaque and undiscoverable', () => {
  const graph = buildFixture();
  const serialized = JSON.stringify(graph);

  assert.equal(/clinic/i.test(serialized), false, 'no restricted title, id, path or owner may be serialized');
  assert.equal(/confidential/i.test(serialized), false);
  assert.equal(graph.nodes.some((node) => node.id === 'repo-clinic' || node.id === 'clinic-manifest' || node.id === 'api-clinic'), false);
  assert.equal(graph.edges.some((edge) => /clinic/.test(`${edge.id} ${edge.from} ${edge.to}`)), false);
  assert.equal(graph.scope.authorizedRepositoryIds.includes('repo-clinic'), false);
  assert.equal(graph.scope.restrictedScopeIdsExposed, false);

  // Opaque aggregate only: no identifying detail for dropped records.
  assert.equal(graph.summary.opaqueExcludedNodeCount, 3);
  assert.equal(graph.summary.opaqueExcludedEdgeCount, 2);

  assert.deepEqual(searchProjectDependencyGraph(graph, 'Clinic'), []);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'Restricted Clinic Repository'), []);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'Confidential'), []);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'clinic-manifest'), []);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'clinic/package.json'), []);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'platform-team').map((hit) => hit.id), ['repo-identity']);
  const platformOwner = graph.ownership.byOwner.find((entry) => entry.owner === 'platform-team');
  assert.deepEqual(platformOwner.nodeIds, ['repo-identity']);

  // Deny precedence: allowlisting a restricted repository still leaves it absent and un-echoed.
  const bothScopes = fixtureInput();
  bothScopes.scope.authorizedRepoIds.push('repo-clinic');
  bothScopes.scope.restrictedRepoIds = ['repo-clinic'];
  const denied = buildProjectDependencyGraph(bothScopes, { now: NOW });
  assert.equal(/clinic/i.test(JSON.stringify(denied)), false);
  assert.equal(denied.scope.authorizedRepositoryIds.includes('repo-clinic'), false);
  assert.equal(denied.summary.opaqueExcludedNodeCount, 3);

  // Ownership alone can never authorize a node with no authorized repository/workspace/project.
  const ghostInput = fixtureInput();
  ghostInput.nodes.push({ id: 'owner-only-ghost', kind: 'manifest', name: 'Owner Only Ghost', owner: 'platform-team' });
  const withGhost = buildProjectDependencyGraph(ghostInput, { now: NOW });
  assert.equal(withGhost.nodes.some((node) => node.id === 'owner-only-ghost'), false);
  assert.deepEqual(searchProjectDependencyGraph(withGhost, 'Owner Only Ghost'), []);
  assert.equal(withGhost.summary.opaqueExcludedNodeCount, 4);
});

test('ownership metadata is reported separately from visibility and never grants it', () => {
  const graph = buildFixture();

  assert.equal(graph.visibility.policy, 'authorized_scope_only');
  assert.equal(graph.visibility.ownershipGrantsVisibility, false);
  assert.equal(graph.visibility.restrictedScopePrecedence, true);
  assert.equal(graph.visibility.visibleNodeCount, 10);
  assert.equal(graph.visibility.visibleNodeCount, graph.nodes.length);
  assert.equal(/platform-team|billing-team|identity-team/.test(JSON.stringify(graph.visibility)), false);
  assert.equal(graph.ownership.policy, 'metadata_only_separate_from_visibility');
  assert.equal(PROJECT_GRAPH_ACCESS.ownershipGrantsVisibility, false);

  assert.deepEqual(graph.ownership.byOwner, [
    { owner: 'billing-team', nodeIds: ['billing-manifest', 'repo-billing'] },
    { owner: 'identity-team', nodeIds: ['api-identity'] },
    { owner: 'platform-team', nodeIds: ['repo-identity'] },
  ]);
  assert.deepEqual(
    graph.ownership.unownedNodeIds,
    ['gateway-manifest', 'profile-manifest', 'repo-gateway', 'repo-profile', 'repo-web', 'web-manifest'],
  );
  assert.equal(graph.summary.ownedNodeCount, 4);
  assert.equal(graph.summary.unownedNodeCount, 6);

  const repoIdentity = graph.nodes.find((node) => node.id === 'repo-identity');
  const billingManifest = graph.nodes.find((node) => node.id === 'billing-manifest');
  assert.equal(repoIdentity.owner, 'platform-team');
  assert.equal(repoIdentity.visibility.authorized, true);
  assert.equal(billingManifest.owner, 'billing-team');
  assert.equal(billingManifest.team, 'commerce');

  // Changing ownership metadata can never make a hidden repository visible.
  const noClinicScopeInput = fixtureInput();
  noClinicScopeInput.scope.restrictedRepoIds = [];
  noClinicScopeInput.scope.authorizedRepoIds = [...AUTHORIZED_REPOS]; // clinic not authorized at all
  const noClinicScope = buildProjectDependencyGraph(noClinicScopeInput, { now: NOW });
  assert.equal(/clinic/i.test(JSON.stringify(noClinicScope)), false);
  assert.equal(noClinicScope.ownership.byOwner.find((entry) => entry.owner === 'platform-team').nodeIds.includes('repo-clinic'), false);
});

test('workspace and project authorization scopes work without a repository id', () => {
  const input = {
    scope: {
      authorizedRepoIds: [],
      authorizedWorkspaceIds: ['ws-a'],
      authorizedProjectIds: ['proj-a'],
      restrictedProjectIds: ['proj-hidden'],
    },
    nodes: [
      { id: 'ws-a', kind: 'workspace', name: 'Workspace A' },
      { id: 'ws-b', kind: 'workspace', name: 'Workspace B' },
      { id: 'proj-a', kind: 'project', name: 'Project A' },
      { id: 'proj-hidden', kind: 'project', name: 'Project Hidden' },
      { id: 'note-a', kind: 'schema', workspaceId: 'ws-a', name: 'Workspace A Schema' },
      { id: 'note-b', kind: 'schema', workspaceId: 'ws-b', name: 'Workspace B Schema' },
      { id: 'note-p', kind: 'event', projectId: 'proj-a', name: 'Project Event' },
      { id: 'note-r', kind: 'manifest', repoId: 'r', name: 'Repo Manifest' },
    ],
    edges: [
      { id: 'e-ws', from: 'note-a', to: 'ws-a', kind: 'depends_on', confidence: 'declared', lastValidatedAt: RECENT },
      { id: 'e-hidden', from: 'note-b', to: 'proj-a', kind: 'depends_on', confidence: 'declared', lastValidatedAt: RECENT },
    ],
  };
  const graph = buildProjectDependencyGraph(input, { now: NOW });
  assert.deepEqual(graph.nodes.map((node) => node.id), ['note-a', 'note-p', 'proj-a', 'ws-a']);
  assert.deepEqual(graph.edges.map((edge) => edge.id), ['e-ws']);
  assert.equal(graph.summary.opaqueExcludedNodeCount, 4);
  assert.equal(graph.summary.opaqueExcludedEdgeCount, 1);
  assert.equal(/hidden|workspace b|note-b/i.test(JSON.stringify(graph)), false);
  assert.equal(graph.nodes.find((node) => node.id === 'ws-a').repoId, null);
  assert.equal(graph.nodes.find((node) => node.id === 'ws-a').workspaceId, 'ws-a');
  assert.equal(graph.nodes.find((node) => node.id === 'proj-a').projectId, 'proj-a');
  assert.deepEqual(graph.scope.authorizedRepositoryIds, []);
  assert.deepEqual(graph.scope.authorizedWorkspaceIds, ['ws-a']);
  assert.deepEqual(graph.scope.authorizedProjectIds, ['proj-a']);
});

// ---------------------------------------------------------------------------
// Confidence / staleness
// ---------------------------------------------------------------------------

test('unknown confidence and missing provenance stay explicit and are never upgraded', () => {
  const graph = buildMini([
    { id: 'e-unknown', from: 'consumer', to: 'api', kind: 'depends_on', unknowns: ['dynamic_import'] },
  ]);
  const edge = graph.edges[0];
  assert.equal(edge.confidence, 'unknown');
  assert.equal(edge.confidenceRank, 0);
  assert.deepEqual(edge.unknowns, [
    'confidence_unknown',
    'dynamic_import',
    'pinned_revision_missing',
    'source_unknown',
    'validation_missing',
  ]);
  assert.deepEqual(edge.source, { kind: 'unknown', ref: null });
  assert.equal(edge.pinnedRevision, null);
  assert.equal(edge.lastValidatedAt, null);
  assert.equal(edge.stale, true);
  assert.deepEqual(edge.staleReasons, ['never_validated', 'revision_unpinned']);
  assert.deepEqual(graph.summary.confidence, { pinned: 0, declared: 0, inferred: 0, unknown: 1 });
  assert.deepEqual(graph.summary.unknownConfidenceEdgeIds, ['e-unknown']);
  assert.equal(graph.summary.unknownConfidenceEdgeCount, 1);

  const compatible = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api', kind: 'add_optional_field' },
    { now: NOW },
  );
  assert.equal(compatible.affectedConsumerCount, 1);
  assert.equal(compatible.affectedConsumers[0].nodeId, 'consumer');
  assert.equal(compatible.affectedConsumers[0].confidence, 'unknown');
  assert.equal(compatible.mergeGate.decision, 'allowed');
  assert.equal(compatible.recommendations.consumerTests[0].confidence, 'unknown');
  assert.equal(compatible.recommendations.consumerTests[0].required, true);

  const breaking = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api', kind: 'remove_field' },
    { now: NOW },
  );
  assert.equal(breaking.affectedConsumers[0].confidence, 'unknown');
  assert.equal(breaking.mergeGate.decision, 'blocked');

  assertGraphError(() => buildMini([miniEdge({ confidence: 'certain' })]), 'invalid_edge_confidence');
});

test('stale edges are detected from age, revision drift, missing or future validation with an injected clock', () => {
  const edges = [
    miniEdge({ id: 'e-fresh' }),
    miniEdge({ id: 'e-expired', lastValidatedAt: STALE }),
    miniEdge({ id: 'e-mismatch', pinnedRevision: 'r1' }),
    miniEdge({ id: 'e-unpinned', pinnedRevision: null }),
    miniEdge({ id: 'e-never', lastValidatedAt: null }),
    miniEdge({ id: 'e-future', lastValidatedAt: FUTURE }),
  ];
  const graph = buildMini(edges);
  const byId = new Map(graph.edges.map((edge) => [edge.id, edge]));

  assert.equal(byId.get('e-fresh').stale, false);
  assert.deepEqual(byId.get('e-fresh').staleReasons, []);
  assert.equal(byId.get('e-expired').stale, true);
  assert.deepEqual(byId.get('e-expired').staleReasons, ['validation_expired']);
  assert.deepEqual(byId.get('e-mismatch').staleReasons, ['revision_mismatch']);
  assert.deepEqual(byId.get('e-unpinned').staleReasons, ['revision_unpinned']);
  assert.ok(byId.get('e-unpinned').unknowns.includes('pinned_revision_missing'));
  assert.deepEqual(byId.get('e-never').staleReasons, ['never_validated']);
  assert.deepEqual(byId.get('e-never').unknowns, ['validation_missing']);
  assert.deepEqual(byId.get('e-future').staleReasons, ['validation_in_future']);

  assert.deepEqual(graph.staleness.staleEdgeIds, [
    'e-expired',
    'e-future',
    'e-mismatch',
    'e-never',
    'e-unpinned',
  ]);
  assert.equal(graph.staleness.staleEdgeCount, 5);
  assert.equal(graph.summary.staleEdgeCount, 5);
  assert.equal(graph.staleness.evaluatedAt, NOW_ISO);
  assert.equal(graph.summary.staleNodeCount, 0);

  // The same edge data is fresh or stale depending only on the injected clock.
  const laterGraph = buildMini(edges, { now: LATER });
  assert.equal(laterGraph.generatedAt, new Date(LATER).toISOString());
  assert.equal(laterGraph.staleness.evaluatedAt, new Date(LATER).toISOString());
  const laterFresh = laterGraph.edges.find((edge) => edge.id === 'e-fresh');
  assert.equal(laterFresh.stale, true);
  assert.deepEqual(laterFresh.staleReasons, ['validation_expired']);

  const longerWindow = buildMini(edges, { now: LATER, staleAfterDays: 60 });
  assert.equal(longerWindow.edges.find((edge) => edge.id === 'e-fresh').stale, false);

  // Revision drift is also caught on a clock-independent basis.
  const retargeted = buildMini([miniEdge({ pinnedRevision: 'r3' })]);
  assert.deepEqual(retargeted.edges[0].staleReasons, ['revision_mismatch']);

  assertGraphError(() => buildMini([miniEdge({ lastValidatedAt: 'not-a-date' })]), 'invalid_last_validated_at');
  assertGraphError(() => buildMini([], { staleAfterDays: -1 }), 'invalid_policy');
  assertGraphError(() => buildMini(edges, { policy: 'not-an-object' }), 'invalid_policy');
});

// ---------------------------------------------------------------------------
// Cycles
// ---------------------------------------------------------------------------

test('cycle detection reports deterministic SCC cycles including self-loops and marks cyclic nodes and edges', () => {
  const graph = buildProjectDependencyGraph(cycleInput(), { now: NOW });

  assert.equal(graph.cycles.length, 2);
  const first = graph.cycles[0];
  const second = graph.cycles[1];
  assert.equal(first.id, 'cycle-1');
  assert.deepEqual(first.nodeIds, ['a', 'b', 'c']);
  assert.deepEqual(first.edgeIds, ['e-a-b', 'e-b-c', 'e-c-a']);
  assert.equal(first.length, 3);
  assert.equal(first.selfLoop, false);
  assert.equal(second.id, 'cycle-2');
  assert.deepEqual(second.nodeIds, ['d']);
  assert.deepEqual(second.edgeIds, ['e-d-d']);
  assert.equal(second.length, 1);
  assert.equal(second.selfLoop, true);

  assert.deepEqual(graph.staleness.staleNodeIds, []);
  const cyclic = graph.nodes.filter((node) => node.inCycle).map((node) => node.id);
  assert.deepEqual(cyclic, ['a', 'b', 'c', 'd']);
  assert.equal(graph.summary.cycleCount, 2);
  assert.equal(graph.summary.cyclicNodeCount, 4);
  assert.equal(graph.nodes.find((node) => node.id === 'e').inCycle, false);
  assert.equal(graph.edges.find((edge) => edge.id === 'e-e-a').inCycle, false);

  // Reversing both input arrays yields the same canonical cycles and digest.
  const reversed = cycleInput();
  reversed.nodes.reverse();
  reversed.edges.reverse();
  const reversedGraph = buildProjectDependencyGraph(reversed, { now: NOW });
  assert.deepEqual(reversedGraph.cycles, graph.cycles);
  assert.equal(reversedGraph.digest, graph.digest);

  const impact = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'a', kind: 'remove_field', previousRevision: 'prev-a' },
    { now: NOW },
  );
  assert.deepEqual(impact.affectedConsumers.map((consumer) => consumer.nodeId), ['c', 'e', 'b']);
  assert.deepEqual(impact.affectedConsumers.find((consumer) => consumer.nodeId === 'b').path, ['b', 'c', 'a']);
  const release = impact.recommendations.coordinatedRelease;
  assert.equal(release.acyclic, false);
  assert.deepEqual(release.order, []);
  assert.deepEqual(release.unresolvedNodeIds, ['a', 'b', 'c', 'e']);
  assert.deepEqual(release.cycleNodeIds, ['a', 'b', 'c']);
  assert.equal(release.phases.at(-1).action, 'break_cycle_or_use_owner_approved_atomic_release');
  assert.deepEqual(release.phases.at(-1).nodeIds, ['a', 'b', 'c', 'e']);

  const rollback = impact.recommendations.rollback;
  assert.equal(rollback.safe, false);
  assert.equal(rollback.recommended, false);
  assert.equal(rollback.automatic, false);
  assert.ok(rollback.blockers.includes('cycle_in_affected_subgraph'));
  assert.ok(rollback.blockers.includes('unpinned_edges_on_affected_paths'));
  assert.ok(release.phases.length >= 2);
});

// ---------------------------------------------------------------------------
// Change impact / merge gate
// ---------------------------------------------------------------------------

test('downstream impact returns direct and transitive authorized consumers with path and weakest confidence', () => {
  const graph = buildFixture();
  const impact = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint', symbol: 'DELETE /v1/identity/sessions' },
    { now: NOW },
  );

  assert.equal(impact.schema, PROJECT_DEPENDENCY_GRAPH_CHANGE_SCHEMA);
  assert.equal(impact.version, PROJECT_DEPENDENCY_GRAPH_VERSION);
  assert.equal(impact.evaluatedAt, NOW_ISO);
  assert.equal(impact.apiNodeId, 'api-identity');
  assert.deepEqual(impact.api, {
    id: 'api-identity',
    name: 'Synthetic Identity API',
    kind: 'api_spec',
    repoId: 'repo-identity',
    revision: 'v2',
  });
  assert.deepEqual(impact.change.kinds, ['remove_endpoint']);
  assert.deepEqual(impact.change.symbols, ['DELETE /v1/identity/sessions']);

  assert.deepEqual(impact.affectedConsumers.map((consumer) => consumer.nodeId), [
    'billing-manifest',
    'profile-manifest',
    'gateway-manifest',
    'web-manifest',
  ]);
  assert.equal(impact.affectedConsumerCount, 4);
  assert.deepEqual(impact.affectedRepos, ['repo-billing', 'repo-gateway', 'repo-profile', 'repo-web']);

  const byId = new Map(impact.affectedConsumers.map((consumer) => [consumer.nodeId, consumer]));
  const billing = byId.get('billing-manifest');
  assert.equal(billing.direct, true);
  assert.equal(billing.depth, 1);
  assert.equal(billing.kind, 'manifest');
  assert.equal(billing.name, 'Billing Service Manifest');
  assert.equal(billing.repoId, 'repo-billing');
  assert.deepEqual(billing.path, ['billing-manifest', 'api-identity']);
  assert.deepEqual(billing.viaEdgeIds, ['e-billing-api']);
  assert.equal(billing.confidence, 'pinned');

  const profile = byId.get('profile-manifest');
  assert.equal(profile.direct, true);
  assert.equal(profile.depth, 1);
  assert.equal(profile.confidence, 'pinned');

  const gateway = byId.get('gateway-manifest');
  assert.equal(gateway.direct, false);
  assert.equal(gateway.depth, 2);
  assert.deepEqual(gateway.path, ['gateway-manifest', 'billing-manifest', 'api-identity']);
  assert.deepEqual(gateway.viaEdgeIds, ['e-gateway-billing', 'e-billing-api']);
  assert.equal(gateway.confidence, 'declared');

  const web = byId.get('web-manifest');
  assert.equal(web.direct, false);
  assert.equal(web.depth, 3);
  assert.deepEqual(web.path, ['web-manifest', 'gateway-manifest', 'billing-manifest', 'api-identity']);
  assert.deepEqual(web.viaEdgeIds, ['e-web-gateway', 'e-gateway-billing', 'e-billing-api']);
  assert.equal(web.confidence, 'inferred');

  // No restricted consumer, title or API may appear in the impact result.
  assert.equal(/clinic|confidential/i.test(JSON.stringify(impact)), false);

  // A leaf with no authorized downstream consumers.
  const leaf = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'web-manifest', kind: 'remove_field' },
    { now: NOW },
  );
  assert.equal(leaf.affectedConsumerCount, 0);
  assert.deepEqual(leaf.affectedConsumers, []);
  assert.equal(leaf.mergeGate.decision, 'blocked');
  assert.equal(leaf.mergeGate.requiresConsumerTests, false);
  assert.equal(leaf.recommendations.coordinatedRelease.required, false);
  assert.equal(leaf.recommendations.rollback.recommended, false);

  assertGraphError(
    () => assessProjectDependencyGraphChange(graph, { apiNodeId: 'api-clinic', kind: 'remove_field' }, { now: NOW }),
    'unknown_api_node',
  );
  assertGraphError(
    () => assessProjectDependencyGraphChange(graph, { apiNodeId: 'api-identity' }, { now: NOW }),
    'invalid_change',
  );
  assertGraphError(
    () => assessProjectDependencyGraphChange(graph, { apiNodeId: 'api-identity', kind: 'remove_field' }),
    'missing_clock',
  );
});

test('incompatible API changes block merge while compatible changes are allowed', () => {
  const graph = buildFixture();

  const breaking = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint', symbol: 'DELETE /v1/identity/sessions' },
    { now: NOW },
  );
  assert.equal(breaking.compatibility, 'breaking');
  assert.equal(breaking.derivedCompatibility, 'breaking');
  assert.equal(breaking.compatibilitySource, 'derived');
  assert.deepEqual(breaking.mergeGate, {
    decision: 'blocked',
    blocked: true,
    blocksIncompatibleMerge: true,
    compatibility: 'breaking',
    affectedConsumerCount: 4,
    requiresConsumerTests: true,
    requiresCoordinatedRelease: true,
    reasons: ['breaking_contract_change', 'affected_authorized_consumers'],
  });

  const compatible = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'add_optional_field', symbol: 'displayName' },
    { now: NOW },
  );
  assert.equal(compatible.compatibility, 'compatible');
  assert.equal(compatible.derivedCompatibility, 'compatible');
  assert.equal(compatible.compatibilitySource, 'derived');
  assert.equal(compatible.mergeGate.decision, 'allowed');
  assert.equal(compatible.mergeGate.blocked, false);
  assert.equal(compatible.mergeGate.blocksIncompatibleMerge, false);
  assert.deepEqual(compatible.mergeGate.reasons, ['compatible_contract_change']);
  assert.equal(compatible.mergeGate.requiresConsumerTests, true);
  assert.equal(compatible.mergeGate.requiresCoordinatedRelease, true);
  assert.equal(compatible.affectedConsumerCount, 4);
  assert.equal(compatible.recommendations.consumerTests.length, 4);

  // A mixed change set takes the worst classification.
  const mixed = assessProjectDependencyGraphChange(
    graph,
    {
      apiNodeId: 'api-identity',
      changes: [
        { kind: 'add_optional_field', symbol: 'displayName' },
        { kind: 'remove_field', symbol: 'legacyId' },
      ],
    },
    { now: NOW },
  );
  assert.equal(mixed.compatibility, 'breaking');
  assert.equal(mixed.derivedCompatibility, 'breaking');
  assert.deepEqual(mixed.change.kinds, ['add_optional_field', 'remove_field']);
  assert.deepEqual(mixed.change.symbols, ['displayName', 'legacyId']);
  assert.equal(mixed.mergeGate.decision, 'blocked');

  // Unknown change kinds are not assumed compatible; they block for owner review.
  const unknown = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'reshape_identity_projection' },
    { now: NOW },
  );
  assert.equal(unknown.derivedCompatibility, 'unknown');
  assert.equal(unknown.compatibility, 'unknown');
  assert.equal(unknown.mergeGate.decision, 'blocked');
  assert.ok(unknown.mergeGate.reasons.includes('unknown_contract_compatibility_requires_owner_review'));
  assert.ok(unknown.mergeGate.reasons.includes('affected_authorized_consumers'));

  // A declared classification can upgrade an unknown kind...
  const declaredBreaking = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'add_lifecycle_field', compatibility: 'breaking' },
    { now: NOW },
  );
  assert.equal(declaredBreaking.compatibility, 'breaking');
  assert.equal(declaredBreaking.compatibilitySource, 'declared');
  assert.equal(declaredBreaking.mergeGate.decision, 'blocked');

  // ...but a declared "compatible" cannot downgrade a known breaking change kind.
  const conflict = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'remove_field', compatibility: 'compatible' },
    { now: NOW },
  );
  assert.equal(conflict.derivedCompatibility, 'breaking');
  assert.equal(conflict.compatibility, 'breaking');
  assert.equal(conflict.compatibilitySource, 'derived_conservative');
  assert.equal(conflict.mergeGate.decision, 'blocked');

  assertGraphError(
    () => assessProjectDependencyGraphChange(graph, { apiNodeId: 'api-identity', kind: 'remove_field', compatibility: 'sometimes' }, { now: NOW }),
    'invalid_change_compatibility',
  );

  // Incompatible changes block even with no known authorized consumers.
  const solo = buildMini([]);
  const soloImpact = assessProjectDependencyGraphChange(solo, { apiNodeId: 'api', kind: 'remove_field' }, { now: NOW });
  assert.equal(soloImpact.affectedConsumerCount, 0);
  assert.equal(soloImpact.mergeGate.decision, 'blocked');
  assert.equal(soloImpact.mergeGate.blocked, true);
  assert.equal(soloImpact.mergeGate.blocksIncompatibleMerge, true);
});

test('breaking change recommends consumer tests and a dependency-first coordinated release', () => {
  const graph = buildFixture();
  const breaking = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint' },
    { now: NOW },
  );

  assert.equal(breaking.automatic, false);
  assert.equal(breaking.executesActions, false);
  assert.deepEqual(breaking.recommendations.consumerTests.map((entry) => entry.consumerId), [
    'billing-manifest',
    'profile-manifest',
    'gateway-manifest',
    'web-manifest',
  ]);
  assert.deepEqual(breaking.recommendations.consumerTests[0], {
    consumerId: 'billing-manifest',
    repoId: 'repo-billing',
    name: 'Billing Service Manifest',
    required: true,
    confidence: 'pinned',
    commands: ['npm test -w billing'],
  });
  assert.deepEqual(breaking.recommendations.providerContractTests, {
    nodeId: 'api-identity',
    required: true,
    commands: ['npm test -- identity-contract'],
  });
  for (const testEntry of breaking.recommendations.consumerTests) assert.equal(testEntry.required, true);

  const release = breaking.recommendations.coordinatedRelease;
  assert.equal(release.required, true);
  assert.equal(release.acyclic, true);
  assert.equal(release.strategy, 'migrate_consumers_before_removing_previous_contract');
  assert.deepEqual(release.order, [
    'api-identity',
    'billing-manifest',
    'profile-manifest',
    'gateway-manifest',
    'web-manifest',
  ]);
  assert.deepEqual(release.unresolvedNodeIds, []);
  assert.deepEqual(release.cycleNodeIds, []);
  assert.deepEqual(release.phases.map((phase) => phase.action), [
    'publish_new_contract_keep_previous_available',
    'migrate_consumers_in_dependency_order',
    'run_consumer_contract_tests',
    'remove_previous_contract_after_all_consumers_validated',
  ]);
  assert.deepEqual(release.phases.map((phase) => phase.phase), [1, 2, 3, 4]);
  assert.deepEqual(release.phases[1].nodeIds, [
    'billing-manifest',
    'profile-manifest',
    'gateway-manifest',
    'web-manifest',
  ]);
  assert.deepEqual(release.phases[3].nodeIds, ['api-identity']);

  const compatible = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'add_optional_field' },
    { now: NOW },
  );
  const compatibleRelease = compatible.recommendations.coordinatedRelease;
  assert.equal(compatibleRelease.strategy, 'producer_first_additive_release');
  assert.deepEqual(compatibleRelease.order, release.order);
  assert.deepEqual(compatibleRelease.phases.map((phase) => phase.action), [
    'release_additive_contract',
    'adopt_compatible_contract',
    'run_consumer_contract_tests',
  ]);

  assert.deepEqual(breaking.graph, {
    schema: PROJECT_DEPENDENCY_GRAPH_SCHEMA,
    graphRevision: graph.graphRevision,
    digest: graph.digest,
  });
  assert.ok(Object.isFrozen(breaking));
  assert.ok(Object.isFrozen(breaking.affectedConsumers[0]));
  assert.ok(Object.isFrozen(breaking.recommendations.coordinatedRelease.order));
});

// ---------------------------------------------------------------------------
// Rollback recommendation
// ---------------------------------------------------------------------------

test('safe rollback recommendation restores the provider revision first and reverses consumer depth', () => {
  const graph = buildFixture();
  const breaking = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint' },
    { now: NOW },
  );
  const rollback = breaking.recommendations.rollback;

  assert.equal(rollback.safe, true);
  assert.equal(rollback.recommended, true);
  assert.equal(rollback.automatic, false);
  assert.equal(rollback.requiresOwnerApproval, true);
  assert.equal(rollback.requiresConsumerTests, true);
  assert.equal(rollback.previousRevision, 'v1');
  assert.deepEqual(rollback.blockers, []);
  assert.deepEqual(rollback.unpinnedEdgeIds, []);
  assert.deepEqual(rollback.pathEdgeIds, [
    'e-billing-api',
    'e-gateway-billing',
    'e-profile-api',
    'e-web-gateway',
  ]);
  assert.equal(rollback.strategy, 'restore_provider_first_then_revert_consumers_deepest_first');
  assert.deepEqual(rollback.sequenceNodeIds, [
    'api-identity',
    'web-manifest',
    'gateway-manifest',
    'billing-manifest',
    'profile-manifest',
  ]);

  assert.equal(rollback.steps.length, 7);
  assert.deepEqual(rollback.steps.map((step) => step.order), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(rollback.steps[0].action, 'restore_provider_revision');
  assert.equal(rollback.steps[0].nodeId, 'api-identity');
  assert.equal(rollback.steps[0].revision, 'v1');
  assert.equal(rollback.steps[1].action, 'rerun_consumer_contract_tests');
  assert.deepEqual(rollback.steps.slice(2, 6).map((step) => step.action), Array(4).fill('restore_consumer_revision'));
  assert.deepEqual(rollback.steps.slice(2, 6).map((step) => step.nodeId), rollback.sequenceNodeIds.slice(1));
  assert.equal(rollback.steps.at(-1).action, 'revalidate_graph');

  // An explicit previous revision overrides the node's previousRevision.
  const explicit = assessProjectDependencyGraphChange(
    graph,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint', previousRevision: 'v0' },
    { now: NOW },
  );
  assert.equal(explicit.recommendations.rollback.previousRevision, 'v0');
  assert.equal(explicit.recommendations.rollback.steps[0].revision, 'v0');
  assert.equal(explicit.recommendations.rollback.safe, true);
});

test('rollback is unsafe when the prior revision, pinned edges or acyclic order are missing or compatibility is unknown', () => {
  // Missing previousRevision on both change and API node.
  const nodesWithoutPrevious = fixtureNodes().map((node) => {
    if (node.id !== 'api-identity') return node;
    const { previousRevision: _previousRevision, ...rest } = node;
    return rest;
  });
  const noPrevious = buildProjectDependencyGraph(
    { ...fixtureInput(), nodes: nodesWithoutPrevious },
    { now: NOW },
  );
  const missingRevision = assessProjectDependencyGraphChange(
    noPrevious,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint' },
    { now: NOW },
  );
  const missingRollback = missingRevision.recommendations.rollback;
  assert.equal(missingRollback.safe, false);
  assert.equal(missingRollback.recommended, false);
  assert.equal(missingRollback.automatic, false);
  assert.equal(missingRollback.previousRevision, null);
  assert.ok(missingRollback.blockers.includes('missing_previous_revision'));
  assert.equal(missingRollback.steps[0].revision, null);

  // Unpinned edge on an affected consumer path.
  const unpinnedEdges = fixtureEdges().map((edge) => (edge.id === 'e-web-gateway' ? { ...edge, pinnedRevision: null } : edge));
  const unpinnedGraph = buildProjectDependencyGraph({ ...fixtureInput(), edges: unpinnedEdges }, { now: NOW });
  const unpinnedImpact = assessProjectDependencyGraphChange(
    unpinnedGraph,
    { apiNodeId: 'api-identity', kind: 'remove_endpoint' },
    { now: NOW },
  );
  const unpinnedRollback = unpinnedImpact.recommendations.rollback;
  assert.equal(unpinnedRollback.safe, false);
  assert.equal(unpinnedRollback.recommended, false);
  assert.ok(unpinnedRollback.blockers.includes('unpinned_edges_on_affected_paths'));
  assert.deepEqual(unpinnedRollback.unpinnedEdgeIds, ['e-web-gateway']);

  // Unknown compatibility requires review before any rollback is considered safe.
  const unknownImpact = assessProjectDependencyGraphChange(
    buildFixture(),
    { apiNodeId: 'api-identity', kind: 'reshape_identity_projection', previousRevision: 'v1' },
    { now: NOW },
  );
  assert.equal(unknownImpact.recommendations.rollback.safe, false);
  assert.ok(unknownImpact.recommendations.rollback.blockers.includes('unknown_compatibility_requires_review'));

  // A cycle on the affected subgraph blocks ordered rollback (see cycle test for details).
  const cycleGraph = buildProjectDependencyGraph(cycleInput(), { now: NOW });
  const cycleImpact = assessProjectDependencyGraphChange(
    cycleGraph,
    { apiNodeId: 'a', kind: 'remove_field', previousRevision: 'prev-a' },
    { now: NOW },
  );
  assert.equal(cycleImpact.recommendations.rollback.safe, false);
  assert.ok(cycleImpact.recommendations.rollback.blockers.includes('cycle_in_affected_subgraph'));
});

// ---------------------------------------------------------------------------
// Versioned corrections
// ---------------------------------------------------------------------------

test('correcting an edge creates a new graph revision and preserves old graph, nodes and visibility', () => {
  const input = fixtureInput();
  for (const edge of input.edges) {
    if (edge.id !== 'e-web-gateway') continue;
    delete edge.confidence;
    delete edge.source;
    delete edge.pinnedRevision;
    delete edge.lastValidatedAt;
  }
  const graph = buildProjectDependencyGraph(input, { now: NOW });
  const oldEdge = graph.edges.find((edge) => edge.id === 'e-web-gateway');
  assert.equal(oldEdge.confidence, 'unknown');
  assert.equal(oldEdge.stale, true);
  assert.deepEqual(graph.summary.unknownConfidenceEdgeIds, ['e-web-gateway']);
  assert.equal(graph.summary.staleEdgeCount, 1);
  const oldSnapshot = JSON.stringify(graph);
  const oldDigest = graph.digest;

  const CORRECTED_AT = NOW + 60_000;
  const corrected = correctProjectDependencyGraphEdge(
    graph,
    {
      edgeId: 'e-web-gateway',
      reason: 'Owner confirmed the manifest dependency and pinned revision',
      actor: 'owner:w297',
      patch: {
        confidence: 'declared',
        source: { kind: 'manifest', ref: 'apps/web/package.json' },
        pinnedRevision: 'g1',
        lastValidatedAt: RECENT,
      },
    },
    { now: CORRECTED_AT },
  );

  assert.equal(JSON.stringify(graph), oldSnapshot, 'input graph must not be mutated');
  assert.equal(graph.graphRevision, 1);
  assert.equal(graph.digest, oldDigest);
  assert.equal(corrected.graphRevision, 2);
  assert.notEqual(corrected, graph);
  assert.notEqual(corrected.digest, oldDigest);
  assert.equal(corrected.digest, digestProjectDependencyGraph(corrected));
  assert.equal(corrected.generatedAt, new Date(CORRECTED_AT).toISOString());
  assert.ok(Object.isFrozen(corrected));

  const newEdge = corrected.edges.find((edge) => edge.id === 'e-web-gateway');
  assert.equal(newEdge.confidence, 'declared');
  assert.equal(newEdge.confidenceRank, 2);
  assert.deepEqual(newEdge.source, { kind: 'manifest', ref: 'apps/web/package.json' });
  assert.equal(newEdge.pinnedRevision, 'g1');
  assert.equal(newEdge.lastValidatedAt, RECENT);
  assert.deepEqual(newEdge.unknowns, []);
  assert.equal(newEdge.stale, false);
  assert.deepEqual(newEdge.staleReasons, []);
  assert.deepEqual(newEdge.unknowns, []);

  assert.deepEqual(corrected.nodes, graph.nodes, 'correction must not touch nodes, ownership or visibility');
  assert.deepEqual(corrected.scope, graph.scope);
  assert.deepEqual(corrected.visibility, graph.visibility);
  assert.deepEqual(corrected.ownership, graph.ownership);
  for (const edge of corrected.edges) {
    if (edge.id === 'e-web-gateway') continue;
    assert.deepEqual(edge, graph.edges.find((candidate) => candidate.id === edge.id));
  }
  assert.deepEqual(corrected.corrections, [
    {
      sequence: 1,
      edgeId: 'e-web-gateway',
      reason: 'Owner confirmed the manifest dependency and pinned revision',
      actor: 'owner:w297',
      correctedAt: new Date(CORRECTED_AT).toISOString(),
      patch: {
        confidence: 'declared',
        source: { kind: 'manifest', ref: 'apps/web/package.json' },
        pinnedRevision: 'g1',
        lastValidatedAt: RECENT,
      },
    },
  ]);
  assert.deepEqual(corrected.summary.unknownConfidenceEdgeIds, []);
  assert.equal(corrected.summary.staleEdgeCount, 0);
  assert.equal(corrected.summary.confidence.unknown, 0);
  assert.equal(corrected.summary.confidence.declared, 2);

  // A second correction appends history and increments the revision again.
  const second = correctProjectDependencyGraphEdge(
    corrected,
    {
      edgeId: 'e-billing-api',
      reason: 'Owner annotated dynamic import provenance',
      patch: { unknowns: ['dynamic_import'] },
    },
    { now: CORRECTED_AT + 1000 },
  );
  assert.equal(second.graphRevision, 3);
  assert.equal(second.corrections.length, 2);
  assert.equal(second.corrections[1].sequence, 2);
  assert.deepEqual(second.corrections[1].patch, { unknowns: ['dynamic_import'] });
  assert.deepEqual(second.edges.find((edge) => edge.id === 'e-billing-api').unknowns, ['dynamic_import']);
  assert.notEqual(second.digest, corrected.digest);

  // Ownership/visibility fields are never correction-editable.
  for (const forbidden of [{ owner: 'attacker' }, { visibility: 'public' }, { team: 'other' }, { repoId: 'repo-clinic' }]) {
    assertGraphError(
      () => correctProjectDependencyGraphEdge(graph, { edgeId: 'e-billing-api', reason: 'x', patch: forbidden }, { now: NOW }),
      'correction_field_not_allowed',
    );
  }
  assertGraphError(
    () => correctProjectDependencyGraphEdge(graph, { edgeId: 'missing-edge', reason: 'x', patch: { confidence: 'pinned' } }, { now: NOW }),
    'unknown_edge',
  );
  assertGraphError(
    () => correctProjectDependencyGraphEdge(graph, { edgeId: 'e-billing-api', reason: 'x', patch: {} }, { now: NOW }),
    'empty_correction',
  );
  assertGraphError(
    () => correctProjectDependencyGraphEdge(graph, { edgeId: 'e-billing-api', patch: { confidence: 'pinned' } }, { now: NOW }),
    'invalid_correction',
  );
  assertGraphError(
    () => correctProjectDependencyGraphEdge(graph, { edgeId: 'e-billing-api', reason: 'x', patch: { confidence: 'certain' } }, { now: NOW }),
    'invalid_edge_confidence',
  );
  assertGraphError(
    () => correctProjectDependencyGraphEdge(graph, { edgeId: 'e-billing-api', reason: 'x', patch: { confidence: 'pinned' } }),
    'missing_clock',
  );

  // Tamper evidence: a modified clone fails digest verification in every reader.
  const tampered = structuredClone(graph);
  tampered.nodes[0].name = 'Tampered API name';
  assert.notEqual(digestProjectDependencyGraph(tampered), tampered.digest);
  assertGraphError(
    () => assessProjectDependencyGraphChange(tampered, { apiNodeId: 'api-identity', kind: 'remove_field' }, { now: NOW }),
    'graph_digest_mismatch',
  );
  assertGraphError(() => searchProjectDependencyGraph(tampered, 'identity'), 'graph_digest_mismatch');
  assertGraphError(
    () => correctProjectDependencyGraphEdge(tampered, { edgeId: 'e-billing-api', reason: 'x', patch: { confidence: 'pinned' } }, { now: NOW }),
    'graph_digest_mismatch',
  );
});

// ---------------------------------------------------------------------------
// Search / scope narrowing
// ---------------------------------------------------------------------------

test('search returns only authorized matches with field and limit options; narrowed scope hides dependencies', () => {
  const graph = buildFixture();

  assert.deepEqual(searchProjectDependencyGraph(graph, 'billing').map((hit) => hit.id), ['billing-manifest', 'repo-billing']);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'identity').map((hit) => hit.id), ['api-identity', 'repo-identity']);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'IDENTITY API').map((hit) => hit.id), ['api-identity']);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'billing', { limit: 1 }).map((hit) => hit.id), ['billing-manifest']);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'billing-team', { fields: ['owner'] }).map((hit) => hit.id), ['billing-manifest', 'repo-billing']);
  assert.deepEqual(searchProjectDependencyGraph(graph, 'packages/billing', { fields: ['path'] }).map((hit) => hit.id), ['billing-manifest']);
  assert.deepEqual(searchProjectDependencyGraph(graph, ''), []);
  assert.deepEqual(searchProjectDependencyGraph(graph, '   '), []);

  const hit = searchProjectDependencyGraph(graph, 'Synthetic Identity API')[0];
  assert.deepEqual(Object.keys(hit).sort(), ['id', 'kind', 'name', 'owner', 'path', 'repoId', 'team', 'version']);
  assert.equal(hit.name, 'Synthetic Identity API');
  assert.ok(Object.isFrozen(hit));
  assert.ok(Object.isFrozen(searchProjectDependencyGraph(graph, 'identity')));

  assertGraphError(() => searchProjectDependencyGraph(graph, 'x', { fields: ['secret'] }), 'invalid_search_fields');
  assertGraphError(() => searchProjectDependencyGraph(graph, 'x', { limit: 0 }), 'invalid_search_limit');
  assertGraphError(() => searchProjectDependencyGraph(graph, 42), 'invalid_query');

  // Authorizing only one repository leaves everything else out — including
  // an otherwise authorized consumer's edge to a now-hidden API node.
  const billingOnly = buildProjectDependencyGraph(
    fixtureInput({ authorizedRepoIds: ['repo-billing'], restrictedRepoIds: ['repo-clinic'] }),
    { now: NOW },
  );
  assert.deepEqual(billingOnly.nodes.map((node) => node.id), ['billing-manifest', 'repo-billing']);
  assert.equal(billingOnly.edges.length, 0);
  assert.deepEqual(searchProjectDependencyGraph(billingOnly, 'identity'), []);
  assert.deepEqual(searchProjectDependencyGraph(billingOnly, 'billing').map((result) => result.id), ['billing-manifest', 'repo-billing']);
  assert.equal(/clinic|profile|gateway|web-manifest|api-identity/i.test(JSON.stringify(billingOnly)), false);
  assert.equal(billingOnly.summary.opaqueExcludedEdgeCount, 6);
});

// ---------------------------------------------------------------------------
// All kinds / input validation / purity
// ---------------------------------------------------------------------------

test('all node and edge kinds are accepted, counted deterministically and aliases normalize', () => {
  const nodes = PROJECT_GRAPH_NODE_KINDS.map((kind) => (kind === 'repository'
    ? { id: 'kind-repository', kind, name: 'Kind repository', lastValidatedAt: RECENT }
    : { id: `kind-${kind}`, kind, repoId: 'kind-repository', name: `Kind ${kind}`, lastValidatedAt: RECENT }));
  const edges = PROJECT_GRAPH_EDGE_KINDS.map((kind) => ({
    id: `edge-${kind}`,
    from: 'kind-manifest',
    to: 'kind-api_spec',
    kind,
    source: { kind: 'manifest', ref: 'package.json' },
    confidence: 'declared',
    pinnedRevision: null,
    lastValidatedAt: RECENT,
  }));
  const graph = buildProjectDependencyGraph(
    { scope: { authorizedRepoIds: ['kind-repository'] }, nodes, edges },
    { now: NOW },
  );
  assert.equal(graph.nodes.length, PROJECT_GRAPH_NODE_KINDS.length);
  assert.equal(graph.edges.length, PROJECT_GRAPH_EDGE_KINDS.length);
  assert.deepEqual(Object.keys(graph.summary.nodesByKind), [...PROJECT_GRAPH_NODE_KINDS]);
  assert.deepEqual(Object.keys(graph.summary.edgesByKind), [...PROJECT_GRAPH_EDGE_KINDS]);
  for (const kind of PROJECT_GRAPH_NODE_KINDS) assert.equal(graph.summary.nodesByKind[kind], 1);
  for (const kind of PROJECT_GRAPH_EDGE_KINDS) assert.equal(graph.summary.edgesByKind[kind], 1);
  assert.equal(graph.summary.confidence.declared, PROJECT_GRAPH_EDGE_KINDS.length);

  const aliasGraph = buildProjectDependencyGraph(
    {
      scope: { authorizedRepoIds: ['r'] },
      nodes: [
        { id: 'r', kind: 'repo', name: 'Repo R' },
        { id: 'm', kind: 'package', repoId: 'r', name: 'Package M' },
        { id: 'a', kind: 'api', repoId: 'r', name: 'API A' },
      ],
      edges: [{ id: 'e1', from: 'm', to: 'a', kind: 'import', confidence: 'declared', source: 'package.json' }],
    },
    { now: NOW },
  );
  assert.deepEqual(aliasGraph.nodes.map((node) => node.kind), ['api_spec', 'shared_package', 'repository']);
  assert.equal(aliasGraph.edges[0].kind, 'imports');
  assert.deepEqual(aliasGraph.edges[0].source, { kind: 'reference', ref: 'package.json' });
});

test('invalid scopes, clocks, node and edge fields fail closed; unauthorized records and dangling edges are opaque', () => {
  assertGraphError(() => buildProjectDependencyGraph({}, { now: NOW }), 'missing_scope');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: [] } }, { now: NOW }), 'empty_scope');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: 'repo-a' } }, { now: NOW }), 'invalid_scope');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [], edges: [] }), 'missing_clock');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [], edges: [] }, { now: 'nope' }), 'invalid_clock');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [], edges: [] }, { clock: 42 }), 'invalid_clock');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [], edges: [] }, { clock: () => { throw new Error('boom'); } }), 'invalid_clock');
  assertGraphError(() => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: {} }, { now: NOW }), 'invalid_input');

  assertGraphError(
    () => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [{ id: 'n', kind: 'bogus', repoId: 'r' }] }, { now: NOW }),
    'invalid_node_kind',
  );
  assertGraphError(
    () => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [{ id: 'n', kind: 'manifest', repoId: 'r', name: '   ' }] }, { now: NOW }),
    'invalid_node_name',
  );
  assertGraphError(
    () => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [{ id: 'n', kind: 'manifest', repoId: 'r' }, { id: 'n', kind: 'manifest', repoId: 'r' }] }, { now: NOW }),
    'duplicate_node_id',
  );
  assertGraphError(
    () => buildProjectDependencyGraph({ scope: { authorizedRepoIds: ['r'] }, nodes: [{ id: 'n', kind: 'manifest', repoId: 'r', metadata: { nested: { a: 1 } } }] }, { now: NOW }),
    'invalid_node_metadata',
  );
  assertGraphError(() => buildMini([miniEdge({ kind: 'calls_somehow' })]), 'invalid_edge_kind');
  assertGraphError(() => buildMini([miniEdge({ id: 'dup' }), miniEdge({ id: 'dup' })]), 'duplicate_edge_id');
  assertGraphError(() => buildMini([miniEdge({ source: 42 })]), 'invalid_edge_source');
  assertGraphError(() => buildMini([miniEdge({ lastValidatedAt: 'not-a-date' })]), 'invalid_last_validated_at');

  // Dangling edge is dropped (could reference a hidden node) and only counted.
  const danglingInput = fixtureInput();
  danglingInput.edges.push({ id: 'e-dangling', from: 'billing-manifest', to: 'ghost-node', kind: 'depends_on', confidence: 'declared', source: 'package.json', lastValidatedAt: RECENT });
  const dangling = buildProjectDependencyGraph(danglingInput, { now: NOW });
  assert.equal(dangling.edges.length, 4);
  assert.equal(dangling.summary.opaqueExcludedEdgeCount, 3);
  assert.equal(dangling.edges.some((edge) => edge.id === 'e-dangling'), false);

  // Garbage restricted records are dropped before validation and never break or leak.
  const garbageInput = fixtureInput();
  garbageInput.nodes.push({ id: 'bad-hidden', kind: 'not-a-kind', repoId: 'repo-clinic', name: 'Hidden' });
  garbageInput.nodes.push({ id: 42, repoId: 'repo-clinic' });
  garbageInput.nodes.push({ id: 'owner-only-ghost', kind: 'manifest', owner: 'platform-team', name: 'Owner Only Ghost' });
  garbageInput.edges.push({ id: 'e-bad-hidden', from: 'ghost', to: 'ghost', kind: 'not-a-kind' });
  const garbage = buildProjectDependencyGraph(garbageInput, { now: NOW });
  assert.equal(garbage.nodes.length, 10);
  assert.equal(garbage.edges.length, 4);
  assert.equal(garbage.summary.opaqueExcludedNodeCount, 6);
  assert.equal(garbage.summary.opaqueExcludedEdgeCount, 3);
  assert.equal(/clinic|ghost|hidden/i.test(JSON.stringify(garbage)), false);
});

test('is pure: no ambient clock, filesystem, network, randomness, timers or process access; injected clock only', () => {
  const sourcePath = fileURLToPath(new URL('../src/projectDependencyGraph.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now/.test(source), false);
  assert.equal(/new Date\(\s*\)/.test(source), false);
  assert.equal(/Math\.random/.test(source), false);
  assert.equal(/node:(fs|net|http|https|dgram|tls|child_process)/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/require\s*\(/.test(source), false);
  assert.equal(/setTimeout|setInterval/.test(source), false);
  assert.equal(/\bprocess\./.test(source), false);
  assert.equal(/node:crypto/.test(source), true);

  let calls = 0;
  const graph = buildProjectDependencyGraph(fixtureInput(), {
    clock: () => {
      calls += 1;
      return new Date(NOW);
    },
  });
  assert.equal(calls, 1);
  assert.equal(graph.generatedAt, NOW_ISO);

  const input = fixtureInput();
  const before = JSON.stringify(input);
  const graphFromNow = buildProjectDependencyGraph(input, { now: NOW });
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(graphFromNow, graph, 'Date-returning clock and numeric now produce the same graph');

  // Assessments, searches and corrections never mutate their graph or inputs.
  const build = buildFixture();
  const buildSnapshot = JSON.stringify(build);
  const change = { apiNodeId: 'api-identity', kind: 'remove_endpoint' };
  const changeSnapshot = JSON.stringify(change);
  assessProjectDependencyGraphChange(build, change, { now: NOW });
  searchProjectDependencyGraph(build, 'identity');
  assert.equal(JSON.stringify(build), buildSnapshot);
  assert.equal(JSON.stringify(change), changeSnapshot);
  assert.deepEqual(PROJECT_GRAPH_EDGE_CORRECTION_FIELDS, ['confidence', 'source', 'pinnedRevision', 'lastValidatedAt', 'unknowns']);
});

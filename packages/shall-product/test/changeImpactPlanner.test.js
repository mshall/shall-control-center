// Tests for the deterministic change-impact / conflict-prediction planner.
// Run on Device B: /usr/local/bin/node --test packages/shall-product/test/changeImpactPlanner.test.js
//
// Node's test runner is the only external machinery: the planner module itself
// has zero imports. These tests assert purity, deterministic ordering,
// fail-closed unknown handling and that the plan never authorizes anything.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  CHANGE_IMPACT_PLAN_SCHEMA,
  CHANGE_IMPACT_POLICY,
  ChangeImpactPlannerError,
  planChangeImpact,
  resolveChangeImpactPolicy,
} from '../src/changeImpactPlanner.js';

const NOW = '2026-12-26T00:00:00.000Z';
const MODULE_PATH = fileURLToPath(new URL('../src/changeImpactPlanner.js', import.meta.url));

function emptyOwnership(extra = {}) {
  return { activeWorktrees: [], queues: [], ...extra };
}

function plan(overrides = {}) {
  return planChangeImpact({
    now: NOW,
    changes: [],
    graph: { knownFiles: [], edges: [] },
    ownership: emptyOwnership(),
    ...overrides,
  });
}

function change(id, extra = {}) {
  return { id, ...extra };
}

function graph(edges, knownFiles, extra = {}) {
  return { edges, knownFiles, ...extra };
}

function always(first, second) {
  return { from: first, to: second, type: 'imports' };
}

function freezeDeep(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) freezeDeep(value[key]);
  return value;
}

function assertNoDates(value, pathHint = 'plan') {
  if (value === null || typeof value !== 'object') return;
  assert.equal(value instanceof Date, false, `${pathHint} must not contain a Date instance`);
  for (const [key, child] of Object.entries(value)) assertNoDates(child, `${pathHint}.${key}`);
}

function reasonByPath(task) {
  return Object.fromEntries(task.closure.allFileReasons.map((entry) => [entry.path, entry]));
}

function factor(task, code) {
  return task.risk.factors.find((entry) => entry.code === code);
}

/* ------------------------------------------------------------------------- */
/* Policy / clock / input validation.                                         */
/* ------------------------------------------------------------------------- */

test('policy defaults are frozen; overrides are validated and cannot authorize merges', () => {
  assert.equal(Object.isFrozen(CHANGE_IMPACT_POLICY), true);
  assert.equal(Object.isFrozen(CHANGE_IMPACT_POLICY.risk.weights), true);
  assert.equal(CHANGE_IMPACT_POLICY.maxTraversalDepth, 16);
  assert.equal(CHANGE_IMPACT_POLICY.risk.thresholds.medium, 25);
  assert.equal(CHANGE_IMPACT_POLICY.risk.thresholds.high, 50);

  const resolved = resolveChangeImpactPolicy({
    maxTraversalDepth: 2,
    risk: { thresholds: { medium: 10, high: 20 } },
  });
  assert.equal(resolved.maxTraversalDepth, 2);
  assert.equal(resolved.risk.thresholds.medium, 10);
  assert.equal(Object.isFrozen(resolved), true);

  assert.throws(
    () => resolveChangeImpactPolicy({ allowMerge: true }),
    (error) => error instanceof ChangeImpactPlannerError && error.code === 'invalid_policy',
  );
  assert.throws(() => resolveChangeImpactPolicy({ autoApprove: true }), /Unknown policy field/);
  assert.throws(() => resolveChangeImpactPolicy({ maxTraversalDepth: -1 }), /maxTraversalDepth/);
  assert.throws(
    () => resolveChangeImpactPolicy({ risk: { thresholds: { medium: 80, high: 20 } } }),
    /medium must be <= high/,
  );
});

test('now is required, validated, and accepted as Date, ISO string or epoch ms', () => {
  assert.throws(
    () => planChangeImpact({ changes: [] }),
    (error) => error instanceof ChangeImpactPlannerError && error.code === 'now_required',
  );
  assert.throws(
    () => planChangeImpact({ now: 'not-a-date', changes: [] }),
    (error) => error.code === 'invalid_now',
  );
  const base = {
    changes: [],
    graph: { knownFiles: ['src/any.js'], edges: [] },
    ownership: emptyOwnership(),
  };
  const fromString = planChangeImpact({ ...base, now: NOW });
  const fromDate = planChangeImpact({ ...base, now: new Date(NOW) });
  const fromEpoch = planChangeImpact({ ...base, now: Date.parse(NOW) });
  assert.equal(fromString.generatedAt, NOW);
  assert.equal(fromDate.generatedAt, NOW);
  assert.equal(fromEpoch.generatedAt, NOW);
  assert.equal(JSON.stringify(fromString), JSON.stringify(fromDate));
  assert.equal(JSON.stringify(fromString), JSON.stringify(fromEpoch));
});

test('empty changes returns needs_input and never authorizes anything', () => {
  const result = plan({ graph: graph([], ['src/any.js']) });
  assert.equal(result.schema, CHANGE_IMPACT_PLAN_SCHEMA);
  assert.equal(result.status, 'needs_input');
  assert.deepEqual(result.tasks, []);
  assert.equal(result.scheduling.strategy, 'needs_input');
  assert.equal(result.sideEffects, false);
  assert.equal(result.advisoryOnly, true);
  assert.equal(result.predictionOnly, true);
  assert.equal(result.conflictObserved, false);
  assert.equal(result.authorization.mergeAuthorized, false);
  assert.equal(result.authorization.autoMerge, false);
  assert.equal(result.authorization.autoApprove, false);
  assert.equal(result.authorization.assignmentAuthorized, false);
  assert.equal(result.authorization.mutationAllowed, false);
  assert.equal(result.authorization.requiresHumanReview, true);
  assert.equal(result.confidence.level, 'very_low');
  assert.deepEqual(result.taskOrder, []);
  assert.equal(result.counts.taskCount, 0);
});

test('changes require a non-empty id and duplicate change ids are rejected', () => {
  assert.throws(() => plan({ changes: [{}] }), (error) => error.code === 'invalid_change');
  assert.throws(() => plan({ changes: [{ id: '   ' }] }), (error) => error.code === 'invalid_change');
  assert.throws(
    () => plan({ changes: [{ id: 'dup' }, { id: 'dup' }] }),
    (error) => error.code === 'duplicate_change_id',
  );
});

test('changes sharing a taskId merge into one task with unioned files', () => {
  const result = plan({
    changes: [
      { id: 'a-1', taskId: 'A', declaredFiles: ['src/a.js'] },
      { id: 'a-2', taskId: 'A', declaredFiles: ['./src/b.js'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js']),
  });
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].taskId, 'A');
  assert.deepEqual(result.tasks[0].changeIds, ['a-1', 'a-2']);
  assert.deepEqual(result.tasks[0].declaredFiles, ['src/a.js', 'src/b.js']);
  assert.deepEqual(result.tasks[0].directFiles, ['src/a.js', 'src/b.js']);
  assert.equal(result.status, 'planned');
});

/* ------------------------------------------------------------------------- */
/* Impact closure.                                                            */
/* ------------------------------------------------------------------------- */

test('closure contains direct files, transitive reverse dependents, tests, interfaces and boundaries', () => {
  const g = graph(
    [
      { from: 'src/b.js', to: 'src/a.js', type: 'imports' },
      { from: 'src/c.js', to: 'src/b.js', type: 'imports' },
      { from: 'src/a.js', to: 'test/a.test.js', type: 'tests' },
      { from: 'src/a.js', to: 'api:users', type: 'interface' },
      { from: 'src/a.js', to: 'packages/core/package.json', type: 'package' },
    ],
    [
      'src/a.js',
      'src/b.js',
      'src/c.js',
      'test/a.test.js',
      'packages/core/package.json',
      'db/migrations/001.sql',
      'config/app.json',
      'package-lock.json',
    ],
  );
  const result = plan({
    changes: [
      {
        id: 'A',
        declaredFiles: ['src/a.js'],
        interfaces: ['contract:users'],
        schemaTouches: ['db/migrations/001.sql', 'schema:users'],
        configFiles: ['config/app.json'],
        lockfiles: ['package-lock.json'],
        tests: ['test/a.test.js'],
      },
    ],
    graph: g,
  });
  const task = result.tasks[0];
  assert.deepEqual(task.directFiles, ['src/a.js']);
  assert.deepEqual(task.reverseDependents, ['src/b.js', 'src/c.js']);
  assert.ok(task.impactFiles.includes('test/a.test.js'));
  assert.ok(task.closureInterfaces.includes('contract:users'));
  assert.ok(task.closureInterfaces.includes('api:users'));
  assert.ok(task.closureSchemaTouches.includes('db/migrations/001.sql'));
  assert.ok(task.closureConfigFiles.includes('config/app.json'));
  assert.deepEqual(task.closureLockfiles, ['package-lock.json']);
  assert.deepEqual(task.closureTests, ['test/a.test.js']);
  assert.deepEqual(task.packageFiles, ['packages/core/package.json']);
  assert.equal(result.status, 'planned');
  assert.equal(task.confidence.level, 'high');

  const byPath = reasonByPath(task);
  assert.deepEqual(byPath['src/b.js'].reasons, ['reverse_dependent']);
  assert.equal(byPath['src/b.js'].depth, 1);
  assert.deepEqual(byPath['src/c.js'].reasons, ['reverse_dependent']);
  assert.equal(byPath['src/c.js'].depth, 2);
  assert.ok(byPath['test/a.test.js'].reasons.includes('test'));
  assert.equal(byPath['db/migrations/001.sql'].reasons.includes('schema'), true);
  assert.equal(byPath['config/app.json'].reasons.includes('config'), true);
  assert.equal(byPath['package-lock.json'].reasons.includes('lockfile'), true);
});

test('a declared file missing from the graph is a blocking unknown, not zero impact', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js', 'src/ghost.js'] }],
    graph: graph([], ['src/a.js', 'src/b.js']),
  });
  const task = result.tasks[0];
  assert.deepEqual(task.unknownFiles, ['src/ghost.js']);
  assert.equal(result.status, 'needs_verification');
  assert.equal(result.scheduling.strategy, 'hold_for_verification');
  assert.equal(task.parallelEligible, false);
  assert.equal(task.blocking, true);
  assert.ok(task.blockingUnknownCodes.includes('unknown_file'));
  assert.ok(result.warnings.some((warning) => warning.code === 'unknown_file' && warning.path === 'src/ghost.js'));
  assert.ok(result.unknowns.some((unknown) => unknown.code === 'unknown_file' && unknown.blocking === true));
});

test('a missing repository graph fails closed and holds for verification', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: undefined,
  });
  const task = result.tasks[0];
  assert.equal(result.status, 'needs_verification');
  assert.equal(result.scheduling.strategy, 'hold_for_verification');
  assert.deepEqual(result.scheduling.waves, []);
  assert.equal(task.wave, null);
  assert.equal(task.parallelEligible, false);
  assert.ok(result.warnings.some((warning) => warning.code === 'graph_unavailable'));
  assert.ok(result.unknowns.some((unknown) => unknown.code === 'graph_unavailable' && unknown.blocking === true));
  assert.equal(result.dataQuality.graph.status, 'unavailable');
  assert.equal(task.risk.level, 'medium');
  assert.equal(task.risk.levelBasis, 'unknown_floor');
  assert.equal(factor(task, 'unknown_impact').points, CHANGE_IMPACT_POLICY.risk.weights.unknown_impact);
  assert.ok(task.confidence.score < 0.3);
});

test('a task without files is blocking, not zero impact', () => {
  const result = plan({
    changes: [{ id: 'A' }],
    graph: graph([], ['src/anything.js']),
  });
  const task = result.tasks[0];
  assert.deepEqual(task.impactFiles, []);
  assert.equal(result.status, 'needs_verification');
  assert.ok(task.blockingUnknownCodes.includes('task_without_files'));
  assert.ok(result.warnings.some((warning) => warning.code === 'task_without_files'));
  assert.ok(result.unknowns.some((unknown) => unknown.code === 'task_without_files' && unknown.blocking === true));
});

test('a partial graph is fail-closed', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js'], { complete: false }),
  });
  assert.equal(result.dataQuality.graph.status, 'partial');
  assert.equal(result.status, 'needs_verification');
  assert.ok(result.warnings.some((warning) => warning.code === 'graph_partial'));
  assert.ok(result.tasks[0].blockingUnknownCodes.includes('graph_partial'));
});

test('estimated files join the closure but lower confidence', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'], estimatedFiles: ['src/b.js'] }],
    graph: graph([always('src/b.js', 'src/a.js')], ['src/a.js', 'src/b.js']),
  });
  const task = result.tasks[0];
  const byPath = reasonByPath(task);
  assert.deepEqual(byPath['src/b.js'].reasons, ['estimated', 'reverse_dependent']);
  assert.ok(task.confidence.reasons.includes('estimated_files_present'));
  assert.ok(task.confidence.score < 0.9);
  assert.equal(task.blocking, false);
  assert.equal(result.status, 'planned');
});

test('a directory or glob path is unexpanded and blocking', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/**'] }],
    graph: graph([], ['src/a.js']),
  });
  assert.ok(result.warnings.some((warning) => warning.code === 'unexpanded_path'));
  assert.ok(result.unknowns.some((unknown) => unknown.code === 'unexpanded_path' && unknown.blocking === true));
  assert.equal(result.status, 'needs_verification');
});

test('path traversal and absolute paths are rejected as blocking unknowns', () => {
  const traversal = plan({
    changes: [{ id: 'A', declaredFiles: ['../secret.js'] }],
    graph: graph([], ['src/a.js']),
  });
  assert.ok(traversal.warnings.some((warning) => warning.code === 'path_traversal'));
  assert.equal(traversal.status, 'needs_verification');

  const absolute = plan({
    changes: [{ id: 'A', declaredFiles: ['/etc/passwd'] }],
    graph: graph([], ['src/a.js']),
  });
  assert.ok(absolute.warnings.some((warning) => warning.code === 'absolute_path'));
  assert.equal(absolute.status, 'needs_verification');
});

/* ------------------------------------------------------------------------- */
/* Ownership snapshot.                                                        */
/* ------------------------------------------------------------------------- */

test('an absent ownership snapshot is unknown, not evidence of no overlap', () => {
  const known = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
  });
  const unknown = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: undefined,
  });
  assert.equal(known.status, 'planned');
  assert.equal(unknown.status, 'needs_verification');
  assert.ok(unknown.warnings.some((warning) => warning.code === 'ownership_unavailable'));
  assert.ok(unknown.tasks[0].blockingUnknownCodes.includes('ownership_unavailable'));
  assert.equal(unknown.dataQuality.ownership.status, 'unavailable');
  assert.ok(unknown.confidence.score < known.confidence.score);
});

test('an empty ownership snapshot is accepted as an explicit no-other-work assertion', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: {},
  });
  assert.equal(result.dataQuality.ownership.status, 'available');
  assert.equal(result.status, 'planned');
  assert.equal(result.warnings.some((warning) => warning.code === 'ownership_unavailable'), false);
  assert.equal(result.tasks[0].blocking, false);
});

test('an ownership entry without changedFiles makes the snapshot partial and holds', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: { activeWorktrees: [{ taskId: 'other', writer: 'dev2' }], queues: [] },
  });
  assert.equal(result.dataQuality.ownership.status, 'partial');
  assert.equal(result.status, 'needs_verification');
  assert.ok(result.warnings.some((warning) => warning.code === 'ownership_entry_without_files'));
  assert.ok(result.tasks[0].blockingUnknownCodes.includes('ownership_partial'));
});

test('an active worktree overlap is an ownership conflict and raises risk', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: {
      activeWorktrees: [
        {
          taskId: 'OTHER',
          writer: 'dev2',
          branch: 'swarm/other',
          baseSha: 'abc123',
          changedFiles: ['src/a.js'],
        },
      ],
      queues: [],
    },
  });
  assert.equal(result.ownershipConflicts.length, 1);
  const conflict = result.ownershipConflicts[0];
  assert.equal(conflict.taskId, 'A');
  assert.equal(conflict.activity, 'active');
  assert.equal(conflict.severity, 'high');
  assert.equal(conflict.owner.writer, 'dev2');
  assert.equal(conflict.owner.branch, 'swarm/other');
  assert.equal(conflict.owner.baseSha, 'abc123');
  assert.equal(conflict.conflictObserved, false);
  assert.deepEqual(conflict.directOverlapFiles, ['src/a.js']);

  const task = result.tasks[0];
  assert.equal(factor(task, 'active_ownership_overlap').points, 25);
  assert.equal(task.posture, 'coordinate_with_active_owner');
  assert.equal(task.parallelEligible, false);
  assert.ok(result.coordination.some((entry) => entry.code === 'coordinate_with_active_owner' && entry.taskIds.includes('A')));

  const shared = result.sharedFileOwnership.find((entry) => entry.file === 'src/a.js');
  assert.ok(shared);
  assert.deepEqual(shared.proposedTaskIds, ['A']);
  assert.equal(shared.currentOwners[0].writer, 'dev2');
  assert.ok(shared.needs.includes('coordinate_with_active_owner'));
  assert.equal(result.status, 'planned');
});

test('queued work overlap is reported with queued severity and coordination', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: {
      activeWorktrees: [],
      queues: [
        { taskId: 'Q', writer: 'queued-dev', branch: 'swarm/q', baseSha: 'def456', changedFiles: ['src/a.js'] },
      ],
    },
  });
  assert.equal(result.ownershipConflicts.length, 1);
  assert.equal(result.ownershipConflicts[0].activity, 'queued');
  assert.equal(factor(result.tasks[0], 'queued_ownership_overlap').points, 12);
  assert.equal(factor(result.tasks[0], 'active_ownership_overlap').points, 0);
  assert.ok(result.coordination.some((entry) => entry.code === 'coordinate_with_queued_owner'));
  assert.ok(
    result.sharedFileOwnership.find((entry) => entry.file === 'src/a.js').needs.includes('coordinate_with_queued_owner'),
  );
});

test("a task's own worktree or claim is not treated as a conflict", () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: {
      activeWorktrees: [{ taskId: 'A', writer: 'self', branch: 'swarm/a', baseSha: 'abc', changedFiles: ['src/a.js'] }],
      queues: [],
      claims: [{ path: 'src/a.js', taskId: 'A', writer: 'self' }],
    },
  });
  assert.equal(result.ownershipConflicts.length, 0);
  assert.equal(factor(result.tasks[0], 'active_ownership_overlap').points, 0);
  assert.equal(result.status, 'planned');
});

test('a shared file between two proposed tasks needs a single writer', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/shared.js'] },
      { id: 'B', declaredFiles: ['src/shared.js'] },
    ],
    graph: graph([], ['src/shared.js']),
  });
  const shared = result.sharedFileOwnership.find((entry) => entry.file === 'src/shared.js');
  assert.ok(shared);
  assert.deepEqual(shared.proposedTaskIds, ['A', 'B']);
  assert.deepEqual(shared.currentOwners, []);
  assert.ok(shared.needs.includes('assign_single_writer'));
  assert.equal(shared.status, 'unresolved');
  assert.equal(result.tasks[0].ownershipNeeds.some((entry) => entry.file === 'src/shared.js'), true);
});

/* ------------------------------------------------------------------------- */
/* Overlap, conflict pairs / groups, coordination.                            */
/* ------------------------------------------------------------------------- */

test('a direct file overlap is a high-severity prediction, a serialize group and split_files coordination', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/shared.js'] },
      { id: 'B', declaredFiles: ['src/shared.js'] },
    ],
    graph: graph([], ['src/shared.js']),
  });
  assert.equal(result.conflictPairs.length, 1);
  const pair = result.conflictPairs[0];
  assert.deepEqual(pair.taskIds, ['A', 'B']);
  assert.equal(pair.severity, 'high');
  assert.deepEqual(pair.directFileOverlap, ['src/shared.js']);
  assert.ok(pair.reasons.includes('direct_file_overlap'));
  assert.equal(pair.predictionOnly, true);
  assert.equal(pair.conflictObserved, false);
  assert.equal(pair.coordinationCodes.includes('split_files'), true);

  assert.equal(result.conflictGroups.length, 1);
  assert.equal(result.conflictGroups[0].mode, 'serialize');
  assert.deepEqual(result.conflictGroups[0].taskIds, ['A', 'B']);
  assert.equal(result.scheduling.strategy, 'sequential');
  assert.deepEqual(result.scheduling.waves, [['A'], ['B']]);
  assert.ok(result.coordination.some((entry) => entry.code === 'split_files' && entry.scope === 'pair'));
  assert.equal(factor(result.tasks[0], 'direct_file_overlap').points, 25);
  assert.equal(result.tasks[0].risk.score, 25);
  assert.equal(result.tasks[0].posture, 'serialize');
  assert.equal(result.tasks[0].parallelEligible, false);
});

test('transitive dependents create an impact-only overlap and a medium-severity pair', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'] },
      { id: 'B', declaredFiles: ['src/b.js'] },
    ],
    graph: graph([always('src/b.js', 'src/a.js')], ['src/a.js', 'src/b.js']),
  });
  const pair = result.conflictPairs[0];
  assert.equal(pair.severity, 'medium');
  assert.deepEqual(pair.directFileOverlap, []);
  assert.deepEqual(pair.impactOnlyOverlap, ['src/b.js']);
  assert.ok(pair.reasons.includes('impact_file_overlap'));
  assert.equal(result.conflictGroups[0].mode, 'split_files');
  assert.ok(result.dependencyOrder.edges.some((edge) => edge.from === 'A' && edge.to === 'B' && edge.reasons.includes('file_dependency')));
  assert.deepEqual(result.taskOrder, ['A', 'B']);
  assert.equal(factor(result.tasks[0], 'impact_overlap').points, 12);
  assert.equal(factor(result.tasks[0], 'direct_file_overlap').points, 0);
});

test('a task that depends on another task interface is ordered after the producer', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'], interfaces: ['api:users'] },
      { id: 'B', declaredFiles: ['src/b.js'], dependsOnInterfaces: ['api:users'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js']),
  });
  assert.deepEqual(result.taskOrder, ['A', 'B']);
  const edge = result.dependencyOrder.edges.find((entry) => entry.from === 'A' && entry.to === 'B');
  assert.ok(edge);
  assert.deepEqual(edge.reasons, ['interface_dependency']);
  assert.deepEqual(result.tasks[1].dependsOnTaskIds, ['A']);
  assert.deepEqual(result.tasks[0].requiredByTaskIds, ['B']);
  assert.ok(result.coordination.some((entry) => entry.code === 'rebase_order' && entry.ordering.join('>') === 'A>B'));
  assert.equal(result.scheduling.strategy, 'sequential');
});

test('explicit dependsOn and dependsOnFiles produce dependency edges and waves', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'] },
      { id: 'B', declaredFiles: ['src/b.js'], dependsOn: ['A'] },
      { id: 'C', declaredFiles: ['src/c.js'], dependsOnFiles: ['src/a.js'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js', 'src/c.js']),
  });
  const edges = result.dependencyOrder.edges.map((edge) => `${edge.from}>${edge.to}:${edge.reasons.join('+')}`);
  assert.deepEqual(edges, ['A>B:explicit_dependency', 'A>C:explicit_file_dependency']);
  assert.deepEqual(result.taskOrder, ['A', 'B', 'C']);
  assert.deepEqual(result.scheduling.waves, [['A'], ['B', 'C']]);
  assert.equal(result.scheduling.strategy, 'parallel_in_waves');
  assert.deepEqual(result.tasks[1].dependsOnTaskIds, ['A']);
  assert.deepEqual(result.tasks[2].dependsOnTaskIds, ['A']);
});

test('topological order is lexicographic among independent tasks and parallel by default', () => {
  const result = plan({
    changes: [
      { id: 'c', declaredFiles: ['src/c.js'] },
      { id: 'a', declaredFiles: ['src/a.js'] },
      { id: 'b', declaredFiles: ['src/b.js'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js', 'src/c.js']),
  });
  assert.deepEqual(result.taskOrder, ['a', 'b', 'c']);
  assert.deepEqual(result.tasks.map((task) => task.taskId), ['a', 'b', 'c']);
  assert.deepEqual(result.scheduling.waves, [['a', 'b', 'c']]);
  assert.equal(result.scheduling.strategy, 'parallel');
  assert.equal(result.conflictPairs.length, 0);
  assert.equal(result.tasks.every((task) => task.posture === 'parallel' && task.parallelEligible), true);
});

test('a dependency cycle is reported, blocks the schedule and asks for a cycle break', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'] },
      { id: 'B', declaredFiles: ['src/b.js'] },
    ],
    graph: graph(
      [
        always('src/b.js', 'src/a.js'),
        always('src/a.js', 'src/b.js'),
      ],
      ['src/a.js', 'src/b.js'],
    ),
  });
  assert.equal(result.status, 'needs_resolution');
  assert.equal(result.dependencyOrder.complete, false);
  assert.deepEqual(result.dependencyOrder.order, []);
  assert.equal(result.dependencyOrder.cycles.length, 1);
  assert.deepEqual(result.dependencyOrder.cycles[0].taskIds, ['A', 'B']);
  assert.deepEqual(result.dependencyOrder.cycleTaskIds, ['A', 'B']);
  assert.equal(result.scheduling.strategy, 'resolve_cycles_first');
  assert.deepEqual(result.scheduling.waves, []);
  assert.equal(result.tasks.every((task) => task.posture === 'resolve_cycle'), true);
  assert.equal(result.tasks.every((task) => task.parallelEligible === false), true);
  assert.equal(result.tasks.every((task) => task.wave === null), true);
  assert.ok(result.coordination.some((entry) => entry.code === 'break_dependency_cycle'));
  assert.equal(factor(result.tasks[0], 'dependency_cycle').points, 20);
});

test('a self-dependency is ignored and does not create a cycle', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'], dependsOn: ['A'] }],
    graph: graph([{ from: 'src/a.js', to: 'src/a.js', type: 'imports' }], ['src/a.js']),
  });
  assert.equal(result.dependencyOrder.complete, true);
  assert.equal(result.dependencyOrder.cycles.length, 0);
  assert.deepEqual(result.tasks[0].dependsOnTaskIds, []);
  assert.ok(result.warnings.some((warning) => warning.code === 'self_dependency_ignored'));
  assert.equal(result.status, 'planned');
});

test('an unknown dependency reference is warned about but not invented as an edge', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'], dependsOn: ['NOPE'] }],
    graph: graph([], ['src/a.js']),
  });
  assert.equal(result.dependencyOrder.edges.length, 0);
  assert.ok(result.warnings.some((warning) => warning.code === 'unknown_dependency_reference'));
  assert.equal(result.status, 'planned');
});

test('a shared schema target is high severity and requires migration ordering', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'], schemaTouches: ['schema:users'] },
      { id: 'B', declaredFiles: ['src/b.js'], schemaTouches: ['schema:users'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js']),
  });
  const pair = result.conflictPairs[0];
  assert.equal(pair.severity, 'high');
  assert.ok(pair.reasons.includes('schema_target_overlap'));
  assert.deepEqual(pair.schemaOverlap, ['schema:users']);
  assert.ok(result.coordination.some((entry) => entry.code === 'migration_order'));
  assert.equal(result.conflictGroups[0].mode, 'serialize');
  assert.equal(factor(result.tasks[0], 'schema_boundary').points, 18);
});

test('a schema touch alone records the boundary factor and task migration coordination', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'], schemaTouches: ['db/migrations/001.sql'] }],
    graph: graph([], ['src/a.js', 'db/migrations/001.sql']),
  });
  const task = result.tasks[0];
  assert.ok(task.impactFiles.includes('db/migrations/001.sql'));
  assert.equal(factor(task, 'schema_boundary').points, CHANGE_IMPACT_POLICY.risk.weights.schema_boundary);
  assert.ok(result.coordination.some((entry) => entry.code === 'migration_order' && entry.scope === 'task'));
  assert.equal(result.scheduling.strategy, 'parallel_with_coordination');
  assert.equal(result.status, 'planned');
});

test('a lockfile overlap is high severity and requires a single writer', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'], lockfiles: ['package-lock.json'] },
      { id: 'B', declaredFiles: ['src/b.js'], lockfiles: ['package-lock.json'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js', 'package-lock.json']),
  });
  const pair = result.conflictPairs[0];
  assert.equal(pair.severity, 'high');
  assert.ok(pair.reasons.includes('lockfile_overlap'));
  assert.deepEqual(pair.lockfileOverlap, ['package-lock.json']);
  assert.ok(result.coordination.some((entry) => entry.code === 'lockfile_single_writer'));
  assert.equal(factor(result.tasks[0], 'lockfile_boundary').points, 20);
});

test('a standalone config touch records the config boundary factor', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'], configFiles: ['config/app.json'] }],
    graph: graph([], ['src/a.js', 'config/app.json']),
  });
  const task = result.tasks[0];
  assert.equal(factor(task, 'config_boundary').points, 6);
  assert.equal(task.blocking, false);
  assert.equal(result.status, 'planned');
});

test('a shared component hit yields a component reference and owner coordination', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/ui/Button.jsx'] }],
    graph: graph([], ['src/ui/Button.jsx'], {
      sharedComponents: [{ id: 'ui-kit', files: ['src/ui/Button.jsx'], owners: ['team-ui'], consumers: ['A'] }],
    }),
  });
  const task = result.tasks[0];
  assert.deepEqual(task.sharedComponentIds, ['ui-kit']);
  assert.equal(task.sharedComponents[0].files[0], 'src/ui/Button.jsx');
  assert.equal(factor(task, 'shared_component').points, 15);
  assert.ok(result.coordination.some((entry) => entry.code === 'shared_component_owner' && entry.components.includes('ui-kit')));
  assert.equal(result.sharedComponents[0].owners[0], 'team-ui');
  assert.equal(result.status, 'planned');
});

test('a shared component map keyed by file merges into a component and flags both tasks', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/ui/Button.jsx'] },
      { id: 'B', declaredFiles: ['src/ui/Label.jsx'] },
    ],
    graph: graph([], ['src/ui/Button.jsx', 'src/ui/Label.jsx'], {
      sharedComponents: {
        'src/ui/Button.jsx': { id: 'ui-kit' },
        'src/ui/Label.jsx': { id: 'ui-kit' },
      },
    }),
    ownership: emptyOwnership(),
  });
  assert.equal(result.sharedComponents.length, 1);
  assert.deepEqual(result.sharedComponents[0].files, ['src/ui/Button.jsx', 'src/ui/Label.jsx']);
  assert.deepEqual(result.tasks.map((task) => task.sharedComponentIds[0]), ['ui-kit', 'ui-kit']);
  const pair = result.conflictPairs[0];
  assert.ok(pair);
  assert.ok(pair.reasons.includes('shared_component_overlap'));
  assert.equal(pair.severity, 'medium');
  assert.equal(result.conflictGroups[0].mode, 'split_files');
  assert.ok(result.coordination.some((entry) => entry.code === 'shared_component_owner' && entry.scope === 'pair'));
});

test('conflict groups are connected components and hard conflicts split waves', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/x.js'] },
      { id: 'B', declaredFiles: ['src/x.js'], interfaces: ['api:z'] },
      { id: 'C', declaredFiles: ['src/c.js'], interfaces: ['api:z'] },
    ],
    graph: graph([], ['src/x.js', 'src/c.js']),
  });
  assert.equal(result.conflictGroups.length, 1);
  assert.deepEqual(result.conflictGroups[0].taskIds, ['A', 'B', 'C']);
  assert.equal(result.conflictGroups[0].mode, 'serialize');
  assert.equal(result.conflictPairs.length, 2);
  assert.deepEqual(result.conflictGroups[0].pairIds, ['A::B', 'B::C']);
  assert.deepEqual(result.scheduling.waves, [['A', 'C'], ['B']]);
  assert.equal(result.scheduling.strategy, 'parallel_in_waves');
});

/* ------------------------------------------------------------------------- */
/* Historical conflict rates.                                                 */
/* ------------------------------------------------------------------------- */

test('historical conflict rates are used only when supplied with samples', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'] },
      { id: 'B', declaredFiles: ['src/b.js'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js']),
    ownership: emptyOwnership({
      historicalConflictRates: { byTask: { A: { rate: 0.5, samples: 10 } } },
    }),
  });
  const taskA = result.tasks[0];
  const taskB = result.tasks[1];
  assert.equal(taskA.historicalConflictRate.available, true);
  assert.equal(taskA.historicalConflictRate.rate, 0.5);
  assert.equal(taskA.historicalConflictRate.samples, 10);
  assert.equal(taskA.historicalConflictRate.provenance, 'caller_supplied');
  assert.equal(factor(taskA, 'historical_conflict_rate').points, 15);
  assert.equal(factor(taskA, 'historical_conflict_rate').status, 'applied');
  assert.equal(taskB.historicalConflictRate.available, false);
  assert.equal(taskB.historicalConflictRate.rate, null);
  assert.equal(result.dataQuality.historicalConflictRates.status, 'supplied');
  assert.equal(result.dataQuality.historicalConflictRates.usableEntryCount, 1);
});

test('unavailable historical rates stay unavailable and never become zero', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
  });
  const task = result.tasks[0];
  assert.equal(task.historicalConflictRate.available, false);
  assert.equal(task.historicalConflictRate.rate, null);
  assert.equal(task.historicalConflictRate.samples, null);
  const histFactor = factor(task, 'historical_conflict_rate');
  assert.equal(histFactor.points, null);
  assert.equal(histFactor.status, 'unavailable');
  assert.equal(histFactor.maxPoints, 30);
  assert.ok(task.risk.unknownFactorCodes.includes('historical_conflict_rate'));
  assert.equal(task.risk.score, 0);
  assert.equal(task.risk.ceiling, 30);
  assert.ok(result.warnings.some((warning) => warning.code === 'historical_conflict_rates_unavailable'));
  assert.ok(result.unknowns.some((unknown) => unknown.code === 'historical_conflict_rates_unavailable' && unknown.blocking === false));
});

test('invalid historical conflict rates are ignored with warnings', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
    ownership: emptyOwnership({
      historicalConflictRates: [
        { taskId: 'A', rate: 2, samples: 5 },
        { taskId: 'A', rate: 0.4 },
      ],
    }),
  });
  assert.equal(result.tasks[0].historicalConflictRate.available, false);
  assert.equal(result.dataQuality.historicalConflictRates.usableEntryCount, 0);
  assert.equal(result.dataQuality.historicalConflictRates.rawEntryCount, 2);
  assert.ok(result.warnings.some((warning) => warning.code === 'invalid_historical_conflict_rate'));
  assert.ok(result.warnings.some((warning) => warning.code === 'historical_conflict_rate_missing_samples'));
  assert.equal(result.status, 'planned');
});

test('pair-scoped historical conflict rates are reported on the conflict pair', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/shared.js'] },
      { id: 'B', declaredFiles: ['src/shared.js'] },
    ],
    graph: graph([], ['src/shared.js']),
    ownership: emptyOwnership({
      historicalConflictRates: [{ pair: ['B', 'A'], rate: 0.25, samples: 4 }],
    }),
  });
  const pair = result.conflictPairs[0];
  assert.equal(pair.historicalConflictRate.available, true);
  assert.equal(pair.historicalConflictRate.rate, 0.25);
  assert.equal(pair.historicalConflictRate.samples, 4);
  assert.equal(pair.historicalConflictRate.provenance, 'caller_supplied');
});

/* ------------------------------------------------------------------------- */
/* Risk score / confidence.                                                   */
/* ------------------------------------------------------------------------- */

test('risk score equals its explicit factor points, is capped at 100 and lists every factor', () => {
  const shared = ['src/a.js'];
  const result = plan({
    changes: [
      {
        id: 'c1',
        taskId: 'A',
        declaredFiles: shared,
        interfaces: ['api:x'],
        schemaTouches: ['schema:t'],
        configFiles: ['config/app.json'],
        lockfiles: ['package-lock.json'],
        dependsOn: ['B'],
      },
      {
        id: 'c2',
        taskId: 'B',
        declaredFiles: shared,
        interfaces: ['api:x'],
        schemaTouches: ['schema:t'],
        configFiles: ['config/app.json'],
        lockfiles: ['package-lock.json'],
        dependsOn: ['A'],
      },
    ],
    graph: graph([], ['src/a.js', 'config/app.json', 'package-lock.json'], {
      sharedComponents: [{ id: 'core', files: ['src/a.js'] }],
    }),
    ownership: {
      activeWorktrees: [{ taskId: 'X', writer: 'w', branch: 'b', baseSha: 's', changedFiles: ['src/a.js'] }],
      queues: [],
      historicalConflictRates: { byTask: { A: { rate: 0.5, samples: 10 } } },
    },
  });
  const task = result.tasks[0];
  assert.equal(task.risk.factors.length, 14);
  assert.deepEqual(task.risk.factors.map((entry) => entry.code), [...task.risk.factors.map((entry) => entry.code)].sort());
  for (const entry of task.risk.factors) {
    assert.equal(typeof entry.label, 'string');
    assert.equal(typeof entry.rationale, 'string');
    assert.ok(entry.points === null || typeof entry.points === 'number');
  }
  const numericSum = task.risk.factors.reduce((sum, entry) => sum + (typeof entry.points === 'number' ? entry.points : 0), 0);
  assert.equal(task.risk.rawScore, numericSum);
  assert.equal(task.risk.score, Math.min(100, numericSum));
  assert.equal(task.risk.capped, true);
  assert.equal(task.risk.score, 100);
  assert.equal(task.risk.level, 'high');
  assert.equal(task.risk.ceiling, 100);
  assert.ok(task.risk.score <= task.risk.ceiling);
  assert.equal(task.risk.unknownFactorCodes.includes('historical_conflict_rate'), false);
});

test('confidence drops when the graph is unavailable and recovers with a complete snapshot', () => {
  const complete = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
  });
  const missing = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: undefined,
  });
  assert.equal(complete.tasks[0].confidence.level, 'high');
  assert.ok(complete.tasks[0].confidence.score >= 0.75);
  assert.ok(missing.tasks[0].confidence.score < complete.tasks[0].confidence.score);
  assert.ok(missing.tasks[0].confidence.reasons.includes('graph_unavailable'));
  assert.ok(complete.tasks[0].confidence.reasons.includes('graph_complete'));
  assert.ok(missing.confidence.score < complete.confidence.score);
});

test('warnings and unknowns are emitted in deterministic sorted order', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['../bad.js', 'src/**', 'src/missing.js'] }],
    graph: graph([], ['src/a.js']),
  });
  const warningCodes = result.warnings.map((warning) => warning.code);
  assert.deepEqual(warningCodes, [...warningCodes].sort());
  const unknownCodes = result.unknowns.map((unknown) => unknown.code);
  assert.deepEqual(unknownCodes, [...unknownCodes].sort());
  assert.ok(result.warnings.length >= 3);
  assert.ok(result.unknowns.length >= 3);
});

/* ------------------------------------------------------------------------- */
/* Determinism, purity, no mutation, never auto-approve.                      */
/* ------------------------------------------------------------------------- */

function richFixture() {
  return {
    now: NOW,
    changes: [
      {
        id: 'c1',
        taskId: 'A',
        declaredFiles: ['src/a.js', 'src/a2.js'],
        estimatedFiles: ['src/est.js'],
        interfaces: ['api:a'],
        schemaTouches: ['schema:a'],
        configFiles: ['config/a.json'],
        lockfiles: ['package-lock.json'],
        tests: ['test/a.test.js'],
      },
      {
        id: 'c2',
        taskId: 'B',
        declaredFiles: ['src/b.js'],
        interfaces: ['api:a'],
        dependsOn: ['A'],
      },
      {
        id: 'c3',
        taskId: 'C',
        declaredFiles: ['src/c.js'],
        schemaTouches: ['schema:a'],
        lockfiles: ['package-lock.json'],
      },
    ],
    graph: {
      edges: [
        { from: 'src/b.js', to: 'src/a.js', type: 'imports' },
        { from: 'src/c.js', to: 'src/b.js', type: 'imports' },
        { from: 'src/a.js', to: 'test/a.test.js', type: 'tests' },
        { from: 'src/a.js', to: 'api:a', type: 'interface' },
      ],
      knownFiles: [
        'src/a.js',
        'src/a2.js',
        'src/est.js',
        'src/b.js',
        'src/c.js',
        'test/a.test.js',
        'config/a.json',
        'package-lock.json',
      ],
      sharedComponents: [{ id: 'comp', files: ['src/a.js', 'src/c.js'] }],
    },
    ownership: {
      activeWorktrees: [
        { taskId: 'X', writer: 'w', branch: 'br', baseSha: 'sha', changedFiles: ['src/a2.js'] },
      ],
      queues: [
        { taskId: 'Q', writer: 'q', branch: 'bq', baseSha: 'sq', changedFiles: ['src/est.js'] },
      ],
      historicalConflictRates: [
        { taskId: 'A', rate: 0.25, samples: 4 },
        { path: 'src/b.js', rate: 0.5, samples: 10 },
      ],
    },
  };
}

function reversedFixture(fixture) {
  const copy = JSON.parse(JSON.stringify(fixture));
  copy.changes = copy.changes.reverse();
  for (const entry of copy.changes) {
    for (const key of ['declaredFiles', 'estimatedFiles', 'interfaces', 'schemaTouches', 'configFiles', 'lockfiles', 'tests']) {
      if (Array.isArray(entry[key])) entry[key] = entry[key].slice().reverse();
    }
  }
  copy.graph.edges = copy.graph.edges.slice().reverse();
  copy.graph.knownFiles = copy.graph.knownFiles.slice().reverse();
  copy.ownership.activeWorktrees = copy.ownership.activeWorktrees.slice().reverse();
  copy.ownership.activeWorktrees[0].changedFiles = copy.ownership.activeWorktrees[0].changedFiles.slice().reverse();
  copy.ownership.queues = copy.ownership.queues.slice().reverse();
  copy.ownership.queues[0].changedFiles = copy.ownership.queues[0].changedFiles.slice().reverse();
  copy.ownership.historicalConflictRates = copy.ownership.historicalConflictRates.slice().reverse();
  return copy;
}

test('reordering equivalent input arrays produces byte-identical output', () => {
  const original = planChangeImpact(richFixture());
  const reordered = planChangeImpact(reversedFixture(richFixture()));
  assert.equal(JSON.stringify(reordered), JSON.stringify(original));
  assert.equal(reordered.status, 'planned');
  assert.ok(original.conflictPairs.length >= 1);
  assert.ok(original.ownershipConflicts.length >= 1);
  assert.ok(original.coordination.length >= 1);
});

test('output is deeply frozen, contains no Date instance and inputs are never mutated', () => {
  const fixture = freezeDeep(JSON.parse(JSON.stringify(richFixture())));
  const before = JSON.stringify(fixture);
  const result = planChangeImpact(fixture);
  assert.equal(JSON.stringify(fixture), before);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.tasks), true);
  assert.equal(Object.isFrozen(result.tasks[0]), true);
  assert.equal(Object.isFrozen(result.tasks[0].closure), true);
  assert.equal(Object.isFrozen(result.tasks[0].closure.allFileReasons[0]), true);
  assert.equal(Object.isFrozen(result.tasks[0].risk.factors[0]), true);
  assert.equal(Object.isFrozen(result.conflictPairs), true);
  assert.equal(Object.isFrozen(result.warnings), true);
  assertNoDates(result);
  assert.equal(JSON.stringify(result).includes('"sideEffects":false'), true);
});

test('the module has zero imports and no ambient clock, randomness, timer, network or filesystem access', () => {
  const source = readFileSync(MODULE_PATH, 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false, 'module must not import anything');
  assert.equal(source.includes('require('), false);
  assert.equal(source.includes('Date.now('), false);
  assert.equal(/new\s+Date\s*\(\s*\)/.test(source), false);
  assert.equal(source.includes('Math.random('), false);
  for (const token of ['setTimeout(', 'setInterval(', 'setImmediate(', 'fetch(', 'child_process', 'node:fs', 'process.', 'console.']) {
    assert.equal(source.includes(token), false, `module must not reference ${token}`);
  }
  assert.equal(source.includes('sideEffects: false'), true);
  assert.equal(source.includes('export function planChangeImpact'), true);
});

test('the plan never authorizes merging or approval, and conflicts are predictions only', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/shared.js'] },
      { id: 'B', declaredFiles: ['src/shared.js'] },
    ],
    graph: graph([], ['src/shared.js']),
  });
  assert.equal(result.authorization.mergeAuthorized, false);
  assert.equal(result.authorization.autoMerge, false);
  assert.equal(result.authorization.autoApprove, false);
  assert.equal(result.authorization.assignmentAuthorized, false);
  assert.equal(result.authorization.mutationAllowed, false);
  assert.equal(result.authorization.requiresHumanReview, true);
  assert.equal('approved' in result, false);
  assert.equal(result.predictionOnly, true);
  assert.equal(result.conflictObserved, false);
  assert.equal(result.conflictPairs.every((pair) => pair.conflictObserved === false && pair.predictionOnly === true), true);
  assert.equal(result.conflictGroups.every((group) => group.conflictObserved === false && group.predictionOnly === true), true);
  assert.ok(result.limits.some((line) => line.includes('No merge')));
  assert.throws(
    () => planChangeImpact({ ...richFixture(), policy: { allowMerge: true } }),
    (error) => error.code === 'invalid_policy',
  );
  assert.throws(
    () => planChangeImpact({ ...richFixture(), policy: { autoApprove: true } }),
    (error) => error.code === 'invalid_policy',
  );
});

/* ------------------------------------------------------------------------- */
/* Graph forms and extras.                                                    */
/* ------------------------------------------------------------------------- */

test('the edges form and the files-adjacency form of the same graph yield identical plans', () => {
  const changes = [{ id: 'A', declaredFiles: ['src/a.js'] }];
  const edgesGraph = {
    knownFiles: ['src/a.js', 'src/b.js', 'test/a.test.js', 'pkg/package.json'],
    edges: [
      { from: 'src/b.js', to: 'src/a.js', type: 'imports' },
      { from: 'src/a.js', to: 'test/a.test.js', type: 'tests' },
      { from: 'src/a.js', to: 'pkg/package.json', type: 'package' },
    ],
  };
  const filesGraph = {
    knownFiles: ['test/a.test.js', 'pkg/package.json'],
    files: {
      'src/a.js': { tests: ['test/a.test.js'], package: ['pkg/package.json'] },
      'src/b.js': { imports: ['src/a.js'] },
    },
  };
  const fromEdges = plan({ changes, graph: edgesGraph });
  const fromFiles = plan({ changes, graph: filesGraph });
  assert.equal(JSON.stringify(fromFiles), JSON.stringify(fromEdges));
  assert.deepEqual(fromFiles.tasks[0].impactFiles, ['src/a.js', 'src/b.js', 'test/a.test.js']);
});

test('graph files map dependents and interfaces are honored', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'] },
      { id: 'B', declaredFiles: ['src/b.js'] },
    ],
    graph: {
      files: {
        'src/a.js': { dependents: ['src/b.js'], interfaces: ['i:a'] },
        'src/b.js': {},
      },
    },
  });
  const task = result.tasks[0];
  assert.deepEqual(task.reverseDependents, ['src/b.js']);
  assert.ok(task.closureInterfaces.includes('i:a'));
  assert.ok(result.dependencyOrder.edges.some((edge) => edge.from === 'A' && edge.to === 'B'));
});

test('a complete knownFiles-only graph clears unknown-file checks', () => {
  const result = plan({
    changes: [{ id: 'A', declaredFiles: ['src/a.js'] }],
    graph: graph([], ['src/a.js']),
  });
  assert.equal(result.dataQuality.graph.status, 'complete');
  assert.equal(result.tasks[0].unknownFiles.length, 0);
  assert.equal(result.tasks[0].blocking, false);
  assert.equal(result.status, 'planned');
  assert.equal(result.confidence.level, 'high');
});

test('disjoint tasks are recommended parallel without coordination', () => {
  const result = plan({
    changes: [
      { id: 'A', declaredFiles: ['src/a.js'] },
      { id: 'B', declaredFiles: ['src/b.js'] },
    ],
    graph: graph([], ['src/a.js', 'src/b.js']),
  });
  assert.equal(result.conflictPairs.length, 0);
  assert.equal(result.conflictGroups.length, 0);
  assert.equal(result.coordination.length, 0);
  assert.equal(result.scheduling.strategy, 'parallel');
  assert.deepEqual(result.scheduling.waves, [['A', 'B']]);
  assert.equal(result.status, 'planned');
  assert.equal(result.tasks.every((task) => task.posture === 'parallel' && task.parallelEligible), true);
  assert.equal(result.summary.parallelEligibleTaskIds.join(','), 'A,B');
});

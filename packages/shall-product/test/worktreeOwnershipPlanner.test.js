// Tests for the pure deterministic worktree ownership and cleanup planner
// (DEVICE-B-WORKTREE-OWNERSHIP-PLANNER · tree tree-5b69afa374319480).
// Deterministic: every timestamp is a literal or derived from the literal NOW;
// no clock, randomness or network is used. The static purity test reads the
// module source text only (node:fs is used by the test, never by the module).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import planWorktreeOwnershipDefault, {
  WORKTREE_OWNERSHIP_PLAN_SCHEMA,
  WORKTREE_OWNERSHIP_PLAN_VERSION,
  WORKTREE_OWNERSHIP_POLICY_VERSION,
  WORKTREE_OWNERSHIP_DEFAULT_POLICY,
  WORKTREE_OWNERSHIP_CLEANUP_REASON_CODES,
  WorktreeOwnershipPlannerError,
  planWorktreeOwnership,
} from '../src/worktreeOwnershipPlanner.js';

const NOW = '2026-12-26T06:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

const ago = (ms) => new Date(NOW_MS - ms).toISOString();
const inMs = (ms) => new Date(NOW_MS + ms).toISOString();

function t(over = {}) {
  return {
    taskId: 't1',
    ownerId: 'o1',
    agentId: 'a1',
    deviceId: 'd1',
    status: 'planned',
    branch: 'swarm/t1',
    baseCommit: SHA_A,
    files: [],
    claims: [],
    dependencies: [],
    ...over,
  };
}

function wt(over = {}) {
  return {
    id: 'wt1',
    repoId: 'repo',
    deviceId: 'd1',
    path: '/w/wt1',
    branch: 'swarm/t1',
    baseSha: SHA_A,
    headSha: SHA_B,
    clean: true,
    dirty: false,
    untracked: false,
    ignored: false,
    unpushedCommits: 0,
    mergedIntoMain: true,
    locked: false,
    lastActivityAt: ago(3 * DAY),
    processRef: null,
    assignedTask: null,
    assignedAgent: null,
    ...over,
  };
}

function safeWt(over = {}) {
  return wt({
    id: 'wt-old',
    path: '/w/wt-old',
    branch: 'swarm/old',
    ...over,
  });
}

function lease(over = {}) {
  return {
    id: 'lease-1',
    ownerId: 'o1',
    task: 't1',
    branch: 'swarm/t1',
    worktreeId: 'wt1',
    fencingToken: 1,
    expiresAt: inMs(HOUR),
    ...over,
  };
}

function allAgents() {
  return [{ id: 'a1' }, { id: 'a2' }];
}

function run(over = {}) {
  return planWorktreeOwnership({
    now: NOW,
    tasks: [],
    worktrees: [],
    leases: [],
    agents: [],
    branches: [],
    policy: {},
    ...over,
  });
}

function assignmentOf(plan, taskId) {
  const found = plan.assignments.find((a) => a.taskId === taskId);
  assert.ok(found, `assignment for ${taskId} exists`);
  return found;
}

function conflictCodes(plan) {
  return plan.conflicts.map((c) => c.code);
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

/* ------------------------------------------------------------------------- */
/* Report shape, determinism basics                                          */
/* ------------------------------------------------------------------------- */

test('report: empty plan has the frozen schema, disabled side effects and zeroed summary', () => {
  const plan = run();
  assert.equal(plan.schema, WORKTREE_OWNERSHIP_PLAN_SCHEMA);
  assert.equal(plan.version, WORKTREE_OWNERSHIP_PLAN_VERSION);
  assert.equal(plan.policyVersion, WORKTREE_OWNERSHIP_POLICY_VERSION);
  assert.equal(plan.generatedAt, NOW);
  assert.equal(plan.nowMs, NOW_MS);
  assert.equal(plan.sideEffects, false);
  assert.equal(plan.deletesAnything, false);
  assert.equal(plan.autoMerge, false);
  assert.equal(plan.policyValid, true);
  assert.equal(plan.policy.cleanupMinAgeMs, WORKTREE_OWNERSHIP_DEFAULT_POLICY.cleanupMinAgeMs);
  assert.deepEqual(plan.assignments, []);
  assert.deepEqual(plan.plannedWorktrees, []);
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.warnings, []);
  assert.equal(plan.warningCount, 0);
  assert.equal(plan.warningsTruncated, false);
  assert.equal(plan.summary.taskCount, 0);
  assert.equal(plan.summary.cleanupEligibleCount, 0);
  assert.equal(plan.cleanup.performed, false);
  assert.equal(plan.recovery.readOnly, true);
  assert.equal(plan.recovery.automatic, false);
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.summary));
  assert.ok(Object.isFrozen(plan.assignments));
  assert.ok(Object.isFrozen(plan.cleanup.candidates));
  assert.ok(Object.isFrozen(plan.notes));
});

test('report: now accepts Date, epoch milliseconds and an offset timestamp; zone-less text is rejected', () => {
  const base = { tasks: [t()], agents: allAgents() };
  const fromString = planWorktreeOwnership({ ...base, now: NOW });
  const fromDate = planWorktreeOwnership({ ...base, now: new Date(NOW) });
  const fromEpoch = planWorktreeOwnership({ ...base, now: NOW_MS });
  const fromOffset = planWorktreeOwnership({ ...base, now: '2026-12-26T10:00:00+04:00' });
  assert.equal(JSON.stringify(fromDate), JSON.stringify(fromString));
  assert.equal(JSON.stringify(fromEpoch), JSON.stringify(fromString));
  assert.equal(JSON.stringify(fromOffset), JSON.stringify(fromString));
  assert.equal(fromDate.generatedAt, NOW);
  assert.throws(() => planWorktreeOwnership({ ...base, now: '2026-12-26T06:00:00' }), (err) => err instanceof WorktreeOwnershipPlannerError && err.code === 'invalid_now');
  assert.throws(() => planWorktreeOwnership({ ...base, now: 'not a time' }), (err) => err.code === 'invalid_now');
});

test('report: non-object input, missing now and malformed arrays throw typed errors', () => {
  assert.throws(() => planWorktreeOwnership(null), (err) => err instanceof WorktreeOwnershipPlannerError && err.code === 'invalid_input');
  assert.throws(() => planWorktreeOwnership('x'), (err) => err.code === 'invalid_input');
  assert.throws(() => planWorktreeOwnership({}), (err) => err.code === 'invalid_now');
  assert.throws(() => planWorktreeOwnership({ now: NOW, tasks: 'not-an-array' }), (err) => err.code === 'invalid_tasks');
  assert.throws(() => planWorktreeOwnership({ now: NOW, worktrees: {} }), (err) => err.code === 'invalid_worktrees');
  assert.throws(() => planWorktreeOwnership({ now: NOW, leases: 4 }), (err) => err.code === 'invalid_leases');
  assert.throws(() => planWorktreeOwnership({ now: NOW, agents: true }), (err) => err.code === 'invalid_agents');
  assert.throws(() => planWorktreeOwnership({ now: NOW, branches: 'x' }), (err) => err.code === 'invalid_branches');
});

test('report: default export is the named planner and missing arrays only warn (bounded)', () => {
  assert.equal(planWorktreeOwnershipDefault, planWorktreeOwnership);
  const plan = planWorktreeOwnership({ now: NOW, tasks: [] });
  const details = plan.warnings.filter((w) => w.code === 'input_missing').map((w) => w.detail).sort();
  assert.deepEqual(details, ['agents', 'branches', 'leases', 'worktrees']);
  assert.equal(plan.warningCount, 4);
  assert.equal(plan.warningsTruncated, false);
  assert.equal(plan.sideEffects, false);
});

/* ------------------------------------------------------------------------- */
/* Assignment: reuse, create, create-branch                                  */
/* ------------------------------------------------------------------------- */

test('assignment: reuses a compatible existing worktree on the same branch and base', () => {
  const plan = run({ tasks: [t()], worktrees: [wt()], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'assigned');
  assert.equal(a.action, 'reuse');
  assert.equal(a.worktreeId, 'wt1');
  assert.equal(a.existingWorktreeId, 'wt1');
  assert.equal(a.candidateWorktreeId, 'wt1');
  assert.equal(a.planned, null);
  assert.deepEqual(a.blockedReasons, []);
  assert.equal(a.startableNow, true);
  assert.equal(a.base.drift, false);
  assert.equal(a.lease, null);
  assert.deepEqual(plan.plannedWorktrees, []);
  assert.equal(plan.summary.reuseCount, 1);
  assert.equal(plan.summary.assignedCount, 1);
  assert.deepEqual(plan.conflicts, []);
});

test('assignment: active task with matching active lease, owner, worktree and fencing token reuses', () => {
  const plan = run({
    tasks: [t({ status: 'active', fencingToken: 1 })],
    worktrees: [wt({ assignedTask: 't1', assignedAgent: 'a1', fencingToken: 1 })],
    leases: [lease()],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'assigned');
  assert.equal(a.action, 'reuse');
  assert.equal(a.worktreeId, 'wt1');
  assert.deepEqual(a.blockedReasons, []);
  assert.equal(a.lease.leaseId, 'lease-1');
  assert.equal(a.lease.status, 'active');
  assert.equal(a.lease.fencingToken, 1);
  assert.equal(a.lease.expiresAt, inMs(HOUR));
  assert.deepEqual(plan.conflicts, []);
  // The actively owned worktree is never cleanup-eligible.
  assert.deepEqual(plan.cleanup.eligible, []);
  const candidate = plan.cleanup.candidates.find((c) => c.worktreeId === 'wt1');
  assert.ok(candidate.reasons.includes('active_lease'));
  assert.ok(candidate.reasons.includes('active_task_assigned'));
});

test('assignment: without a compatible worktree a deterministic worktree/branch plan is created', () => {
  const plan = run({ tasks: [t()], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'assigned');
  assert.equal(a.action, 'create_worktree');
  assert.equal(a.worktreeId, 'wt-t1');
  assert.equal(a.branch, 'swarm/t1');
  assert.deepEqual(a.planned, {
    worktreeId: 'wt-t1',
    worktreeName: 'wt-t1',
    branch: 'swarm/t1',
    baseCommit: SHA_A,
    createWorktree: true,
    createBranch: true,
    branchExists: false,
  });
  assert.deepEqual(plan.plannedWorktrees, [
    {
      taskId: 't1',
      worktreeId: 'wt-t1',
      worktreeName: 'wt-t1',
      branch: 'swarm/t1',
      baseCommit: SHA_A,
      createWorktree: true,
      createBranch: true,
      branchExists: false,
    },
  ]);
  assert.equal(plan.summary.createWorktreeCount, 1);
  assert.equal(plan.cleanup.performed, false);
  assert.equal(plan.deletesAnything, false);
});

test('assignment: a missing branch is derived deterministically from the task id', () => {
  const plan = run({ tasks: [t({ branch: undefined })], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.branch, 'swarm/t1');
  assert.equal(a.action, 'create_worktree');
  assert.equal(a.planned.branch, 'swarm/t1');
  assert.equal(a.worktreeId, 'wt-t1');
  assert.equal(a.baseCommit, SHA_A);
});

test('assignment: an existing unattached branch is reused (createBranch false, branchExists true)', () => {
  const plan = run({ tasks: [t()], agents: allAgents(), branches: ['swarm/t1'] });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.action, 'create_worktree');
  assert.deepEqual(a.planned, {
    worktreeId: 'wt-t1',
    worktreeName: 'wt-t1',
    branch: 'swarm/t1',
    baseCommit: SHA_A,
    createWorktree: true,
    createBranch: false,
    branchExists: true,
  });
  assert.deepEqual(a.blockedReasons, []);
});

test('assignment: a pinned worktree on another branch gets a create_branch plan', () => {
  const plan = run({
    tasks: [t({ worktreeId: 'wt1' })],
    worktrees: [wt({ branch: 'swarm/old' })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'assigned');
  assert.equal(a.action, 'create_branch');
  assert.equal(a.worktreeId, 'wt1');
  assert.equal(a.planned.createWorktree, false);
  assert.equal(a.planned.createBranch, true);
  assert.equal(a.planned.branch, 'swarm/t1');
  assert.equal(a.planned.branchExists, false);
  assert.equal(a.planned.worktreeName, 'wt1');
});

test('assignment: create_branch knows an existing branch and does not recreate it', () => {
  const plan = run({
    tasks: [t({ worktreeId: 'wt1' })],
    worktrees: [wt({ branch: 'swarm/old' })],
    branches: ['swarm/t1'],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.action, 'create_branch');
  assert.equal(a.planned.branchExists, true);
  assert.equal(a.planned.createBranch, false);
  assert.equal(a.planned.createWorktree, false);
});

test('assignment: two worktrees on one branch are ambiguous and block reuse', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ id: 'wt1' }), wt({ id: 'wt2', path: '/w/wt2' })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.equal(a.action, 'blocked');
  assert.ok(a.blockedReasons.includes('worktree_conflict'));
  assert.equal(a.worktreeId, null);
  const conflict = plan.conflicts.find((c) => c.code === 'worktree_conflict');
  assert.ok(conflict);
  assert.deepEqual(conflict.worktreeIds, ['wt1', 'wt2']);
  assert.deepEqual(conflict.taskIds, ['t1']);
});

test('assignment: slug-colliding task ids receive distinct deterministic worktree names and branches', () => {
  const plan = run({
    tasks: [
      t({ taskId: 'Task A', ownerId: 'o1', agentId: 'a1', branch: undefined }),
      t({ taskId: 'task-a', ownerId: 'o2', agentId: 'a2', branch: undefined }),
    ],
    agents: allAgents(),
  });
  assert.equal(plan.assignments.length, 2);
  const names = plan.assignments.map((a) => a.worktreeId);
  const branches = plan.assignments.map((a) => a.branch);
  assert.equal(new Set(names).size, 2);
  assert.equal(new Set(branches).size, 2);
  for (const a of plan.assignments) {
    assert.equal(a.status, 'assigned');
    assert.equal(a.action, 'create_worktree');
    assert.match(a.branch, /^swarm\/task-a-[0-9a-f]{8}$/);
    assert.equal(a.planned.branch, a.branch);
  }
  assert.deepEqual(plan.conflicts, []);
});

test('assignment: terminal tasks get no assignment and are excluded from planning', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't-done', status: 'done', branch: 'swarm/t-done' }),
      t({ taskId: 't-cancel', status: 'cancelled', branch: 'swarm/t-cancel' }),
      t({ taskId: 't-live' }),
    ],
    agents: allAgents(),
  });
  assert.deepEqual(plan.assignments.map((a) => a.taskId), ['t-live']);
  assert.equal(plan.summary.terminalTaskCount, 2);
  assert.equal(plan.summary.planTaskCount, 1);
  assert.equal(plan.summary.taskCount, 3);
});

test('dependency: a task whose dependency is unfinished waits and keeps its ownership plan', () => {
  const plan = run({
    tasks: [t({ taskId: 't1' }), t({ taskId: 't2', branch: 'swarm/t2', dependencies: ['t1'] })],
    agents: allAgents(),
  });
  const first = assignmentOf(plan, 't1');
  const second = assignmentOf(plan, 't2');
  assert.equal(first.status, 'assigned');
  assert.equal(first.startableNow, true);
  assert.equal(second.status, 'waiting');
  assert.equal(second.action, 'create_worktree');
  assert.equal(second.dependencyState, 'waiting');
  assert.deepEqual(second.waitingOn, ['t1']);
  assert.equal(second.startableNow, false);
  assert.deepEqual(second.blockedReasons, []);
  assert.deepEqual(plan.dependencyOrder.layers, [
    { layer: 0, taskIds: ['t1'] },
    { layer: 1, taskIds: ['t2'] },
  ]);
  assert.deepEqual(plan.dependencyOrder.order, ['t1', 't2']);
});

/* ------------------------------------------------------------------------- */
/* Conflicts                                                                  */
/* ------------------------------------------------------------------------- */

test('conflict: two non-terminal tasks claiming the same branch are both blocked', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/shared' }),
      t({ taskId: 't2', branch: 'swarm/shared' }),
    ],
    agents: allAgents(),
  });
  const conflict = plan.conflicts.find((c) => c.code === 'branch_conflict');
  assert.ok(conflict);
  assert.equal(conflict.branch, 'swarm/shared');
  assert.deepEqual(conflict.taskIds, ['t1', 't2']);
  for (const id of ['t1', 't2']) {
    const a = assignmentOf(plan, id);
    assert.equal(a.status, 'blocked');
    assert.equal(a.action, 'blocked');
    assert.equal(a.worktreeId, null);
    assert.deepEqual(a.blockedReasons, ['branch_conflict']);
  }
  assert.deepEqual(plan.plannedWorktrees, []);
  assert.equal(plan.summary.blockedCount, 2);
});

test('conflict: two active tasks on one branch are blocked (with active leases they also raise lease conflicts)', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', ownerId: 'o1', agentId: 'a1', status: 'active', branch: 'swarm/shared', fencingToken: 1 }),
      t({ taskId: 't2', ownerId: 'o2', agentId: 'a2', status: 'active', branch: 'swarm/shared', fencingToken: 2 }),
    ],
    leases: [
      lease({ id: 'l1', ownerId: 'o1', task: 't1', branch: 'swarm/shared', worktreeId: null, fencingToken: 1 }),
      lease({ id: 'l2', ownerId: 'o2', task: 't2', branch: 'swarm/shared', worktreeId: null, fencingToken: 2 }),
    ],
    agents: allAgents(),
  });
  for (const id of ['t1', 't2']) {
    const a = assignmentOf(plan, id);
    assert.equal(a.status, 'blocked');
    assert.ok(a.blockedReasons.includes('branch_conflict'));
    assert.ok(a.blockedReasons.includes('lease_conflict'));
  }
  assert.ok(plan.conflicts.some((c) => c.code === 'branch_conflict'));
  assert.ok(plan.conflicts.some((c) => c.code === 'lease_conflict'));
});

test('conflict: two tasks pinned to the same worktree block worktree_conflict', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', worktreeId: 'wt1', branch: 'swarm/t1' }),
      t({ taskId: 't2', worktreeId: 'wt1', branch: 'swarm/t2' }),
    ],
    worktrees: [wt({ branch: 'swarm/base' })],
    agents: allAgents(),
  });
  const conflict = plan.conflicts.find((c) => c.code === 'worktree_conflict');
  assert.ok(conflict);
  assert.deepEqual(conflict.worktreeIds, ['wt1']);
  assert.deepEqual(conflict.taskIds, ['t1', 't2']);
  for (const id of ['t1', 't2']) {
    const a = assignmentOf(plan, id);
    assert.equal(a.status, 'blocked');
    assert.deepEqual(a.blockedReasons, ['worktree_conflict']);
  }
});

test('conflict: duplicate task ids produce one blocked assignment and a duplicate_task_id conflict', () => {
  const plan = run({
    tasks: [t({ taskId: 'dup' }), t({ taskId: 'dup', ownerId: 'o2' })],
    agents: allAgents(),
  });
  const conflicts = plan.conflicts.filter((c) => c.code === 'duplicate_task_id');
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].taskIds, ['dup']);
  const dups = plan.assignments.filter((a) => a.taskId === 'dup');
  assert.equal(dups.length, 1);
  assert.equal(dups[0].status, 'blocked');
  assert.deepEqual(dups[0].blockedReasons, ['duplicate_task_id']);
  assert.equal(plan.summary.duplicateTaskIdCount, 1);
  assert.equal(plan.summary.planTaskCount, 0);
  assert.ok(plan.warnings.some((w) => w.code === 'duplicate_task_id'));
});

test('conflict: a worktree assigned to another task is wrong owner and blocks reuse', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ assignedTask: 't-other', assignedAgent: 'a2' })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('worktree_wrong_owner'));
  assert.ok(plan.conflicts.some((c) => c.code === 'worktree_wrong_owner' && c.worktreeIds.includes('wt1')));
});

test('conflict: a worktree assigned to another agent is wrong owner and blocks reuse', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ assignedTask: 't1', assignedAgent: 'a2' })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['worktree_wrong_owner']);
});

test('conflict: agent-bound worktree without the task binding fails closed (worktree_task_unbound)', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ assignedTask: null, assignedAgent: 'a1' })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['worktree_task_unbound']);
});

test('conflict: a task-bound worktree without its agent record fails closed (worktree_agent_unknown)', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ assignedTask: 't1', assignedAgent: null })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['worktree_agent_unknown']);
});

/* ------------------------------------------------------------------------- */
/* Leases, expiry and fencing                                               */
/* ------------------------------------------------------------------------- */

function activeCase(over = {}) {
  const taskOver = over.task ?? {};
  const worktreeOver = over.worktree ?? {};
  const leaseOver = over.lease ?? {};
  return run({
    tasks: [t({
      status: 'active',
      fencingToken: 1,
      ...taskOver,
    })],
    worktrees: [wt({
      assignedTask: 't1',
      assignedAgent: 'a1',
      fencingToken: 1,
      ...worktreeOver,
    })],
    leases: over.leases === undefined ? [lease(leaseOver)] : over.leases,
    agents: over.agents ?? allAgents(),
    ...(over.extra ?? {}),
  });
}

test('lease: an expired lease blocks an active task (lease_expired) and is not silently reused', () => {
  const plan = activeCase({ lease: { expiresAt: ago(HOUR) } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['lease_expired']);
  assert.equal(a.lease, null);
  assert.ok(plan.conflicts.some((c) => c.code === 'lease_expired' && c.leaseIds.includes('lease-1')));
  const suggestion = plan.recovery.suggestions.find((s) => s.suggestion === 'reclaim_expired_lease');
  assert.ok(suggestion);
  assert.equal(suggestion.readOnly, true);
  assert.equal(suggestion.automatic, false);
});

test('lease: a released lease blocks an active task (lease_released)', () => {
  const plan = activeCase({ lease: { state: 'released' } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['lease_released']);
});

test('lease: an active task with no lease fails closed (lease_missing)', () => {
  const plan = activeCase({ leases: [] });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['lease_missing']);
  assert.ok(plan.warnings.some((w) => w.code === 'active_task_lease_missing'));
  assert.ok(plan.recovery.suggestions.some((s) => s.suggestion === 'attach_active_lease' && s.taskId === 't1'));
});

test('lease: a lease with unknown expiry fails closed (lease_expiry_unknown)', () => {
  const plan = activeCase({ lease: { expiresAt: undefined } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('lease_expiry_unknown'));
  assert.ok(plan.warnings.some((w) => w.code === 'lease_expiry_unknown' && w.leaseId === 'lease-1'));
});

test('lease: fencing token mismatch blocks the assignment', () => {
  const plan = activeCase({ lease: { fencingToken: 2 } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('fencing_token_mismatch'));
  assert.ok(plan.conflicts.some((c) => c.code === 'fencing_token_mismatch' && c.leaseIds.includes('lease-1')));
});

test('lease: a missing fencing token on an active lease fails closed', () => {
  const plan = activeCase({ lease: { fencingToken: undefined } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('fencing_token_missing'));
  assert.ok(plan.warnings.some((w) => w.code === 'lease_fencing_token_missing'));
});

test('lease: task fencing token must equal the worktree fence even without a lease mismatch', () => {
  const plan = activeCase({ task: { fencingToken: 9 } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('fencing_token_mismatch'));
});

test('lease: lease owner mismatch blocks the assignment', () => {
  const plan = activeCase({ lease: { ownerId: 'o-other' } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['lease_owner_mismatch']);
  assert.ok(plan.conflicts.some((c) => c.code === 'lease_owner_mismatch'));
});

test('lease: lease branch mismatch blocks the assignment', () => {
  const plan = activeCase({ lease: { branch: 'swarm/other' } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['lease_branch_mismatch']);
});

test('lease: lease worktree mismatch blocks the assignment', () => {
  const plan = activeCase({ lease: { worktreeId: 'wt-elsewhere' } });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['lease_worktree_mismatch']);
});

test('lease: two active leases for the same task conflict (lease_conflict)', () => {
  const second = lease({ id: 'lease-2', fencingToken: 1 });
  const plan = activeCase({ leases: [lease(), second] });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('lease_conflict'));
  assert.ok(plan.conflicts.some((c) => c.code === 'lease_conflict' && c.leaseIds.includes('lease-2')));
});

test('lease: another task holding an active lease on the branch blocks a planned task', () => {
  const plan = run({
    tasks: [t({ taskId: 't2', branch: 'swarm/t2', ownerId: 'o2', agentId: 'a2' })],
    leases: [lease({ id: 'lease-other', ownerId: 'o1', task: 't1', branch: 'swarm/t2', worktreeId: null, fencingToken: 1 })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't2');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('lease_conflict'));
  assert.ok(plan.conflicts.some((c) => c.code === 'lease_conflict'));
});

test('lease: two active leases on one worktree are a scope conflict and block both tasks', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', ownerId: 'o1', agentId: 'a1', status: 'active', branch: 'swarm/t1', worktreeId: 'wt1', fencingToken: 1 }),
      t({ taskId: 't2', ownerId: 'o2', agentId: 'a2', status: 'active', branch: 'swarm/t2', worktreeId: 'wt1', fencingToken: 2 }),
    ],
    worktrees: [wt({ branch: 'swarm/base' })],
    leases: [
      lease({ id: 'l1', ownerId: 'o1', task: 't1', branch: 'swarm/t1', worktreeId: 'wt1', fencingToken: 1 }),
      lease({ id: 'l2', ownerId: 'o2', task: 't2', branch: 'swarm/t2', worktreeId: 'wt1', fencingToken: 2 }),
    ],
    agents: allAgents(),
  });
  for (const id of ['t1', 't2']) {
    const a = assignmentOf(plan, id);
    assert.equal(a.status, 'blocked');
    assert.ok(a.blockedReasons.includes('lease_conflict'));
  }
  const scope = plan.conflicts.find((c) => c.code === 'lease_conflict' && c.scope === 'worktree' && c.leaseIds.length === 2);
  assert.ok(scope);
  assert.deepEqual(scope.leaseIds, ['l1', 'l2']);
  assert.deepEqual(scope.worktreeIds, ['wt1']);
});

test('lease: an expired lease does not block a planned task (stale ownership is advisory only)', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt()],
    leases: [lease({ expiresAt: ago(HOUR), ownerId: 'o9', fencingToken: 77 })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'assigned');
  assert.equal(a.action, 'reuse');
  assert.deepEqual(a.blockedReasons, []);
  assert.ok(plan.conflicts.some((c) => c.code === 'lease_expired' && c.leaseIds.includes('lease-1')));
  assert.ok(plan.recovery.suggestions.some((s) => s.suggestion === 'reclaim_expired_lease'));
});

/* ------------------------------------------------------------------------- */
/* Unknown / malformed ownership fails closed                               */
/* ------------------------------------------------------------------------- */

test('fail-closed: unknown task status blocks the task', () => {
  const plan = run({ tasks: [t({ status: 'mystery' })], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('unknown_task_status'));
  assert.equal(a.planned, null);
});

test('fail-closed: missing owner, agent and device each block', () => {
  const plan = run({
    tasks: [t({ ownerId: undefined, agentId: undefined, deviceId: undefined })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['agent_missing', 'device_missing', 'owner_missing']);
});

test('fail-closed: an unknown agent blocks ownership', () => {
  const plan = run({ tasks: [t({ agentId: 'ghost' })], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['agent_unknown']);
  assert.ok(plan.warnings.some((w) => w.code === 'agent_unknown' && w.taskId === 't1'));
});

test('fail-closed: an inactive agent blocks ownership', () => {
  const plan = run({ tasks: [t()], agents: [{ id: 'a1', active: false }] });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['agent_inactive']);
});

test('fail-closed: agent owner and device mismatches block ownership', () => {
  const ownerMismatch = run({ tasks: [t()], agents: [{ id: 'a1', ownerId: 'o-other' }] });
  assert.deepEqual(assignmentOf(ownerMismatch, 't1').blockedReasons, ['agent_owner_mismatch']);
  const deviceMismatch = run({ tasks: [t()], agents: [{ id: 'a1', deviceId: 'd-other' }] });
  assert.deepEqual(assignmentOf(deviceMismatch, 't1').blockedReasons, ['agent_device_mismatch']);
});

test('fail-closed: a missing or malformed base commit blocks', () => {
  const missing = run({ tasks: [t({ baseCommit: undefined })], agents: allAgents() });
  assert.deepEqual(assignmentOf(missing, 't1').blockedReasons, ['base_invalid']);
  const malformed = run({ tasks: [t({ baseCommit: 'not-a-sha' })], agents: allAgents() });
  assert.deepEqual(assignmentOf(malformed, 't1').blockedReasons, ['base_invalid']);
});

test('fail-closed: malformed claims or dependencies block instead of ignoring the claim', () => {
  const badClaims = run({ tasks: [t({ files: 'src/a.js' })], agents: allAgents() });
  assert.deepEqual(assignmentOf(badClaims, 't1').blockedReasons, ['claims_malformed']);
  const badClaimEntry = run({ tasks: [t({ claims: [42] })], agents: allAgents() });
  assert.deepEqual(assignmentOf(badClaimEntry, 't1').blockedReasons, ['claims_malformed']);
  const badDeps = run({ tasks: [t({ dependencies: 't0' })], agents: allAgents() });
  assert.deepEqual(assignmentOf(badDeps, 't1').blockedReasons, ['dependencies_malformed']);
  const badDepEntry = run({ tasks: [t({ dependencies: [7] })], agents: allAgents() });
  assert.deepEqual(assignmentOf(badDepEntry, 't1').blockedReasons, ['dependencies_malformed']);
});

test('fail-closed: a pinned worktree that does not exist blocks with worktree_unknown', () => {
  const plan = run({ tasks: [t({ worktreeId: 'wt-missing' })], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['worktree_unknown']);
  assert.ok(plan.warnings.some((w) => w.code === 'worktree_unknown' && w.taskId === 't1'));
});

test('fail-closed: a malformed worktree record makes the ownership graph incomplete for every task', () => {
  const plan = run({
    tasks: [t(), t({ taskId: 't2', branch: 'swarm/t2' })],
    worktrees: [null],
    agents: allAgents(),
  });
  assert.equal(plan.summary.ownershipGraphIncomplete, true);
  for (const a of plan.assignments) {
    assert.equal(a.status, 'blocked');
    assert.ok(a.blockedReasons.includes('ownership_graph_incomplete'));
  }
  assert.ok(plan.warnings.some((w) => w.code === 'invalid_worktree_record'));
  // Direct call without the optional arrays: absence is warned, never guessed.
  const bare = planWorktreeOwnership({ now: NOW, tasks: [t()], worktrees: [null], agents: allAgents() });
  assert.ok(bare.warnings.some((w) => w.code === 'input_missing' && w.detail === 'leases'));
  assert.ok(bare.warnings.some((w) => w.code === 'input_missing' && w.detail === 'branches'));
});

test('fail-closed: a malformed lease record makes the ownership graph incomplete for every task', () => {
  const plan = run({
    tasks: [t()],
    leases: [{ ownerId: 'o1', task: 't1', branch: 'swarm/t1' }],
    agents: allAgents(),
  });
  assert.equal(plan.summary.ownershipGraphIncomplete, true);
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('ownership_graph_incomplete'));
  assert.ok(plan.warnings.some((w) => w.code === 'invalid_lease_record'));
});

test('dependency: a missing dependency blocks; failed dependency blocks; both are reported', () => {
  const missingPlan = run({
    tasks: [t({ dependencies: ['t-ghost'] })],
    agents: allAgents(),
  });
  const missingA = assignmentOf(missingPlan, 't1');
  assert.equal(missingA.status, 'blocked');
  assert.ok(missingA.blockedReasons.includes('dependency_missing'));
  assert.deepEqual(missingPlan.dependencyOrder.missingDependencies, [{ taskId: 't1', dependencyId: 't-ghost' }]);
  assert.ok(missingPlan.warnings.some((w) => w.code === 'dependency_missing'));

  const failedPlan = run({
    tasks: [
      t({ taskId: 't0', status: 'cancelled', branch: 'swarm/t0' }),
      t({ taskId: 't1', dependencies: ['t0'] }),
    ],
    agents: allAgents(),
  });
  const failedA = assignmentOf(failedPlan, 't1');
  assert.equal(failedA.status, 'blocked');
  assert.ok(failedA.blockedReasons.includes('dependency_failed'));
  assert.deepEqual(failedPlan.dependencyOrder.failedDependencies, [
    { taskId: 't1', dependencyId: 't0', status: 'cancelled' },
  ]);
});

test('dependency: a cycle blocks every task in it and is reported in dependencyOrder', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1', dependencies: ['t2'] }),
      t({ taskId: 't2', branch: 'swarm/t2', dependencies: ['t1'] }),
    ],
    agents: allAgents(),
  });
  assert.deepEqual(plan.dependencyOrder.cycleTaskIds, ['t1', 't2']);
  assert.deepEqual(plan.dependencyOrder.layers, []);
  for (const id of ['t1', 't2']) {
    const a = assignmentOf(plan, id);
    assert.equal(a.status, 'blocked');
    assert.ok(a.blockedReasons.includes('dependency_cycle'));
    assert.equal(a.dependencyState, 'blocked');
    assert.equal(a.startableNow, false);
  }
  assert.ok(plan.warnings.some((w) => w.code === 'dependency_cycle'));
});

test('dependency: layers order a diamond without inventing edges', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1' }),
      t({ taskId: 't2', branch: 'swarm/t2', dependencies: ['t1'] }),
      t({ taskId: 't3', branch: 'swarm/t3', dependencies: ['t2'] }),
      t({ taskId: 't4', branch: 'swarm/t4', dependencies: ['t1'] }),
    ],
    agents: allAgents(),
  });
  assert.deepEqual(plan.dependencyOrder.layers, [
    { layer: 0, taskIds: ['t1'] },
    { layer: 1, taskIds: ['t2', 't4'] },
    { layer: 2, taskIds: ['t3'] },
  ]);
  assert.deepEqual(plan.dependencyOrder.order, ['t1', 't2', 't4', 't3']);
  assert.equal(assignmentOf(plan, 't1').startableNow, true);
  for (const id of ['t2', 't3', 't4']) {
    assert.equal(assignmentOf(plan, id).status, 'waiting');
    assert.equal(assignmentOf(plan, id).startableNow, false);
  }
  assert.deepEqual(assignmentOf(plan, 't3').waitingOn, ['t2']);
});

/* ------------------------------------------------------------------------- */
/* Base drift                                                                 */
/* ------------------------------------------------------------------------- */

test('base drift: a worktree whose recorded base differs from the task base blocks reuse', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ baseSha: SHA_B })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['base_drift']);
  assert.equal(a.base.drift, true);
  assert.equal(a.base.worktreeBaseSha, SHA_B);
  const conflict = plan.conflicts.find((c) => c.code === 'base_drift');
  assert.ok(conflict);
  assert.deepEqual(conflict.worktreeIds, ['wt1']);
  assert.ok(plan.recovery.suggestions.some((s) => s.suggestion === 'resolve_base_drift' && s.taskId === 't1'));
});

test('base drift: unknown worktree base fails closed (base_unknown)', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ baseSha: undefined })],
    agents: allAgents(),
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['base_unknown']);
  assert.ok(plan.warnings.some((w) => w.code === 'worktree_base_unknown'));
});

test('base drift: an existing unattached branch record with another base is drift', () => {
  const plan = run({
    tasks: [t()],
    agents: allAgents(),
    branches: [{ name: 'swarm/t1', baseSha: SHA_C }],
  });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.ok(a.blockedReasons.includes('base_drift'));
  assert.ok(plan.conflicts.some((c) => c.code === 'base_drift' && c.branch === 'swarm/t1'));
});

test('base drift: an explicit baseDrift flag blocks reuse', () => {
  const plan = run({
    tasks: [t()],
    worktrees: [wt({ baseDrift: true })],
    agents: allAgents(),
  });
  assert.ok(assignmentOf(plan, 't1').blockedReasons.includes('base_drift'));
});

/* ------------------------------------------------------------------------- */
/* Protection flags on reuse                                                 */
/* ------------------------------------------------------------------------- */

test('protection: locked, current, lead-reserved and flagged worktrees cannot be reused', () => {
  for (const [flag, reason] of [
    [{ locked: true }, 'worktree_locked'],
    [{ current: true }, 'protected_current'],
    [{ lead: true }, 'protected_lead'],
    [{ reservedForLead: true }, 'protected_lead'],
    [{ protected: true }, 'protected_flag'],
    [{ exists: false }, 'worktree_missing'],
  ]) {
    const plan = run({ tasks: [t()], worktrees: [wt(flag)], agents: allAgents() });
    const a = assignmentOf(plan, 't1');
    assert.equal(a.status, 'blocked');
    assert.ok(a.blockedReasons.includes(reason), `${reason} expected in ${a.blockedReasons.join(',')}`);
  }
});

test('protection: a task device that differs from the worktree device is a mismatch', () => {
  const plan = run({ tasks: [t()], worktrees: [wt({ deviceId: 'd2' })], agents: allAgents() });
  const a = assignmentOf(plan, 't1');
  assert.equal(a.status, 'blocked');
  assert.deepEqual(a.blockedReasons, ['worktree_device_mismatch']);
});

/* ------------------------------------------------------------------------- */
/* Cleanup eligibility: only the fully safe worktree is eligible             */
/* ------------------------------------------------------------------------- */

test('cleanup: a fully safe old worktree is eligible; the report remains advisory only', () => {
  const plan = run({ worktrees: [safeWt()] });
  assert.deepEqual(plan.cleanup.eligible, ['wt-old']);
  assert.equal(plan.cleanup.candidates.length, 1);
  const c = plan.cleanup.candidates[0];
  assert.equal(c.worktreeId, 'wt-old');
  assert.equal(c.eligible, true);
  assert.deepEqual(c.reasons, []);
  assert.equal(c.ageMs, 3 * DAY);
  assert.deepEqual(c.staleLeaseIds, []);
  assert.deepEqual(c.activeTaskClaimIds, []);
  assert.equal(c.facts.cleanliness, 'clean');
  assert.equal(plan.cleanup.performed, false);
  assert.equal(plan.cleanup.evaluatedAt, NOW);
  assert.equal(plan.cleanup.cleanupMinAgeMs, 24 * HOUR);
  assert.equal(typeof plan.cleanup.apply, 'undefined');
  assert.equal(typeof plan.cleanup.delete, 'undefined');
});

test('cleanup: dirty, untracked or ignored content can never be eligible', () => {
  for (const [over, reason] of [
    [{ dirty: true }, 'worktree_not_clean'],
    [{ clean: false }, 'worktree_not_clean'],
    [{ untracked: true }, 'worktree_not_clean'],
    [{ ignored: true }, 'worktree_not_clean'],
    [{ untrackedCount: 1 }, 'worktree_not_clean'],
    [{ ignoredCount: 2 }, 'worktree_not_clean'],
    [{ clean: true, dirty: true }, 'worktree_not_clean'],
  ]) {
    const plan = run({ worktrees: [safeWt(over)] });
    assert.deepEqual(plan.cleanup.eligible, [], `eligible for ${JSON.stringify(over)}`);
    const c = plan.cleanup.candidates[0];
    assert.equal(c.eligible, false);
    assert.ok(c.reasons.includes(reason), `${reason} expected in ${c.reasons.join(',')}`);
  }
});

test('cleanup: unpushed commits, unmerged state and locked worktrees are never eligible', () => {
  for (const [over, reason] of [
    [{ unpushedCommits: 1 }, 'unpushed_commits'],
    [{ mergedIntoMain: false }, 'not_merged_into_main'],
    [{ locked: true }, 'worktree_locked'],
  ]) {
    const plan = run({ worktrees: [safeWt(over)] });
    assert.deepEqual(plan.cleanup.eligible, []);
    assert.ok(plan.cleanup.candidates[0].reasons.includes(reason));
  }
});

test('cleanup: a process reference or active process count protects the worktree', () => {
  const withString = run({ worktrees: [safeWt({ processRef: 'pid:4242' })] });
  assert.deepEqual(withString.cleanup.eligible, []);
  assert.ok(withString.cleanup.candidates[0].reasons.includes('process_active'));
  const withObject = run({ worktrees: [safeWt({ processRef: { pid: 4242 } })] });
  assert.ok(withObject.cleanup.candidates[0].reasons.includes('process_active'));
  const withCount = run({ worktrees: [safeWt({ processCount: 1 })] });
  assert.ok(withCount.cleanup.candidates[0].reasons.includes('process_active'));
});

test('cleanup: current, lead-reserved and explicitly protected worktrees are never eligible', () => {
  for (const [over, reason] of [
    [{ current: true }, 'protected_current'],
    [{ isCurrent: true }, 'protected_current'],
    [{ lead: true }, 'protected_lead'],
    [{ reservedForLead: true }, 'protected_lead'],
    [{ protected: true }, 'protected_flag'],
    [{ exists: false }, 'worktree_missing'],
  ]) {
    const plan = run({ worktrees: [safeWt(over)] });
    assert.deepEqual(plan.cleanup.eligible, []);
    assert.ok(plan.cleanup.candidates[0].reasons.includes(reason));
  }
});

test('cleanup: recent or future activity is not eligible; the age boundary is inclusive', () => {
  const recent = run({ worktrees: [safeWt({ lastActivityAt: ago(HOUR) })] });
  assert.deepEqual(recent.cleanup.eligible, []);
  assert.ok(recent.cleanup.candidates[0].reasons.includes('too_recent'));

  const boundary = run({
    worktrees: [safeWt({ lastActivityAt: ago(DAY) })],
    policy: { cleanupMinAgeMs: DAY },
  });
  assert.deepEqual(boundary.cleanup.eligible, ['wt-old']);

  const zeroAge = run({
    worktrees: [safeWt({ lastActivityAt: NOW })],
    policy: { cleanupMinAgeMs: 0 },
  });
  assert.deepEqual(zeroAge.cleanup.eligible, ['wt-old']);

  const future = run({ worktrees: [safeWt({ lastActivityAt: inMs(HOUR) })] });
  assert.deepEqual(future.cleanup.eligible, []);
  assert.ok(future.cleanup.candidates[0].reasons.includes('activity_in_future'));
});

test('cleanup: unknown state fails closed for cleanliness, locks, unpushed, merge and activity', () => {
  const cases = [
    [{ clean: undefined }, 'worktree_cleanliness_unknown'],
    [{ untracked: undefined }, 'worktree_cleanliness_unknown'],
    [{ ignored: undefined }, 'worktree_cleanliness_unknown'],
    [{ locked: undefined }, 'lock_state_unknown'],
    [{ unpushedCommits: undefined }, 'unpushed_unknown'],
    [{ mergedIntoMain: undefined }, 'merge_state_unknown'],
    [{ lastActivityAt: undefined }, 'activity_unknown'],
  ];
  for (const [over, reason] of cases) {
    const plan = run({ worktrees: [safeWt(over)] });
    assert.deepEqual(plan.cleanup.eligible, [], `eligible for ${JSON.stringify(over)}`);
    const c = plan.cleanup.candidates[0];
    assert.equal(c.eligible, false);
    assert.ok(c.reasons.includes(reason), `${reason} expected in ${c.reasons.join(',')}`);
  }
});

test('cleanup: an active task assignment or branch claim protects the worktree', () => {
  const assignedPlan = run({
    tasks: [t({ taskId: 't-live', branch: 'swarm/live' })],
    worktrees: [safeWt({ assignedTask: 't-live' })],
    agents: allAgents(),
  });
  assert.deepEqual(assignedPlan.cleanup.eligible, []);
  const assignedCandidate = assignedPlan.cleanup.candidates[0];
  assert.ok(assignedCandidate.reasons.includes('active_task_assigned'));

  const claimPlan = run({
    tasks: [t({ taskId: 't-live', branch: 'swarm/old' })],
    worktrees: [safeWt()],
    agents: allAgents(),
  });
  assert.deepEqual(claimPlan.cleanup.eligible, []);
  const claimCandidate = claimPlan.cleanup.candidates[0];
  assert.ok(claimCandidate.reasons.includes('active_task_claim'));
  assert.deepEqual(claimCandidate.activeTaskClaimIds, ['t-live']);
});

test('cleanup: an unknown assigned task or agent is never eligible', () => {
  const unknownTask = run({ worktrees: [safeWt({ assignedTask: 'ghost' })] });
  assert.deepEqual(unknownTask.cleanup.eligible, []);
  assert.ok(unknownTask.cleanup.candidates[0].reasons.includes('assigned_task_unknown'));

  const unknownAgent = run({ worktrees: [safeWt({ assignedAgent: 'ghost' })] });
  assert.deepEqual(unknownAgent.cleanup.eligible, []);
  assert.ok(unknownAgent.cleanup.candidates[0].reasons.includes('assigned_agent_unknown'));

  const activeAgent = run({ worktrees: [safeWt({ assignedAgent: 'a1' })], agents: [{ id: 'a1', active: true }] });
  assert.deepEqual(activeAgent.cleanup.eligible, []);
  assert.ok(activeAgent.cleanup.candidates[0].reasons.includes('assigned_agent_active'));

  const inactiveAgent = run({ worktrees: [safeWt({ assignedAgent: 'a1' })], agents: [{ id: 'a1', active: false }] });
  assert.deepEqual(inactiveAgent.cleanup.eligible, ['wt-old']);
});

test('cleanup: an active lease or unknown-expiry lease protects the worktree', () => {
  const activePlan = run({
    worktrees: [safeWt()],
    leases: [lease({ id: 'l-old', ownerId: 'o-old', task: 't-old', branch: 'swarm/old', worktreeId: 'wt-old', fencingToken: 1, expiresAt: inMs(HOUR) })],
  });
  assert.deepEqual(activePlan.cleanup.eligible, []);
  assert.ok(activePlan.cleanup.candidates[0].reasons.includes('active_lease'));
  assert.ok(activePlan.recovery.suggestions.some((s) => s.suggestion === 'reclaim_stale_lease' && s.leaseId === 'l-old'));

  const unknownPlan = run({
    worktrees: [safeWt()],
    leases: [lease({ id: 'l-old', ownerId: 'o-old', task: 't-old', branch: 'swarm/old', worktreeId: 'wt-old', fencingToken: 1, expiresAt: undefined })],
  });
  assert.deepEqual(unknownPlan.cleanup.eligible, []);
  assert.ok(unknownPlan.cleanup.candidates[0].reasons.includes('lease_expiry_unknown'));
});

test('cleanup: an expired lease is reported but does not make the worktree unsafe to list', () => {
  const plan = run({
    worktrees: [safeWt()],
    leases: [lease({ id: 'l-old', ownerId: 'o-old', task: 't-old', branch: 'swarm/old', worktreeId: 'wt-old', fencingToken: 1, expiresAt: ago(HOUR) })],
  });
  assert.deepEqual(plan.cleanup.eligible, ['wt-old']);
  assert.deepEqual(plan.cleanup.candidates[0].staleLeaseIds, ['l-old']);
  assert.ok(plan.recovery.suggestions.some((s) => s.suggestion === 'reclaim_expired_lease' && s.leaseId === 'l-old'));
});

test('cleanup: invalid cleanup policy disables every candidate (fail closed)', () => {
  const plan = run({ worktrees: [safeWt()], policy: { cleanupMinAgeMs: -1 } });
  assert.equal(plan.policyValid, false);
  assert.equal(plan.policy.cleanupMinAgeMs, null);
  assert.deepEqual(plan.cleanup.eligible, []);
  assert.ok(plan.cleanup.candidates[0].reasons.includes('cleanup_policy_invalid'));
});

test('cleanup: only safe entries from a mixed list are eligible and reasons stay in the known vocabulary', () => {
  const plan = run({
    worktrees: [
      safeWt(),
      safeWt({ id: 'wt-dirty', path: '/w/wt-dirty', branch: 'swarm/dirty', dirty: true }),
      safeWt({ id: 'wt-unpushed', path: '/w/wt-unpushed', branch: 'swarm/unpushed', unpushedCommits: 2 }),
      safeWt({ id: 'wt-locked', path: '/w/wt-locked', branch: 'swarm/locked', locked: true }),
      safeWt({ id: 'wt-recent', path: '/w/wt-recent', branch: 'swarm/recent', lastActivityAt: ago(HOUR) }),
      safeWt({ id: 'wt-unmerged', path: '/w/wt-unmerged', branch: 'swarm/unmerged', mergedIntoMain: false }),
    ],
  });
  assert.deepEqual(plan.cleanup.eligible, ['wt-old']);
  assert.equal(plan.cleanup.candidates.length, 6);
  const vocabulary = new Set(WORKTREE_OWNERSHIP_CLEANUP_REASON_CODES);
  for (const c of plan.cleanup.candidates) {
    for (const reason of c.reasons) assert.ok(vocabulary.has(reason), `unknown cleanup reason ${reason}`);
    if (c.eligible) assert.deepEqual(c.reasons, []);
  }
  assert.deepEqual(plan.cleanup.candidates.find((c) => c.worktreeId === 'wt-dirty').reasons, ['worktree_not_clean']);
  assert.deepEqual(plan.cleanup.candidates.find((c) => c.worktreeId === 'wt-unpushed').reasons, ['unpushed_commits']);
  assert.deepEqual(plan.cleanup.candidates.find((c) => c.worktreeId === 'wt-locked').reasons, ['worktree_locked']);
  assert.deepEqual(plan.cleanup.candidates.find((c) => c.worktreeId === 'wt-recent').reasons, ['too_recent']);
  assert.deepEqual(plan.cleanup.candidates.find((c) => c.worktreeId === 'wt-unmerged').reasons, ['not_merged_into_main']);
});

/* ------------------------------------------------------------------------- */
/* Shared claims, serialization and safe parallelism                        */
/* ------------------------------------------------------------------------- */

test('claims: independent claim-disjoint tasks may run in parallel', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1' }),
      t({ taskId: 't2', branch: 'swarm/t2' }),
      t({ taskId: 't3', branch: 'swarm/t3' }),
    ],
    agents: allAgents(),
  });
  assert.deepEqual(plan.parallelism.groups, [{ layer: 0, taskIds: ['t1', 't2', 't3'] }]);
  assert.deepEqual(plan.parallelism.parallelSafePairs, [['t1', 't2'], ['t1', 't3'], ['t2', 't3']]);
  assert.equal(plan.parallelism.maxGroupSize, 3);
  assert.deepEqual(plan.parallelism.mustNotRunInParallelPairs, []);
  assert.deepEqual(plan.serialization.mustSerializePairs, []);
  assert.deepEqual(plan.serialization.claimGroups, []);
});

test('claims: a shared file claim must serialize and is kept out of one parallel group', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1', files: ['src/a.js'] }),
      t({ taskId: 't2', branch: 'swarm/t2', files: ['src/a.js'] }),
      t({ taskId: 't3', branch: 'swarm/t3', files: ['src/b.js'] }),
    ],
    agents: allAgents(),
  });
  assert.deepEqual(plan.serialization.mustSerializePairs, [['t1', 't2']]);
  assert.deepEqual(plan.parallelism.mustNotRunInParallelPairs, [['t1', 't2']]);
  const groups = plan.parallelism.groups.map((g) => g.taskIds);
  assert.ok(groups.some((ids) => ids.includes('t1') && ids.includes('t3')));
  assert.ok(!groups.some((ids) => ids.includes('t1') && ids.includes('t2')));
  const group = plan.serialization.claimGroups.find((g) => g.claim === 'file:src/a.js');
  assert.ok(group);
  assert.deepEqual(group.taskIds, ['t1', 't2']);
  assert.equal(group.pairs[0].relation, 'must_serialize');
  assert.equal(group.pairs[0].preferredOrder, null);
  assert.deepEqual(plan.parallelism.parallelSafePairs, [['t1', 't3']]);
});

test('claims: path spellings are normalized to one file claim; non-file resource claims are exact', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1', files: ['./src/a.js'] }),
      t({ taskId: 't2', branch: 'swarm/t2', claims: ['file:src//a.js'] }),
      t({ taskId: 't3', branch: 'swarm/t3', claims: ['db:users'] }),
      t({ taskId: 't4', branch: 'swarm/t4', claims: ['db:users'] }),
    ],
    agents: allAgents(),
  });
  assert.equal(assignmentOf(plan, 't1').claims[0], 'file:src/a.js');
  assert.equal(assignmentOf(plan, 't2').claims[0], 'file:src/a.js');
  const fileGroup = plan.serialization.claimGroups.find((g) => g.claim === 'file:src/a.js');
  assert.ok(fileGroup);
  assert.deepEqual(fileGroup.taskIds, ['t1', 't2']);
  const dbGroup = plan.serialization.claimGroups.find((g) => g.claim === 'db:users');
  assert.ok(dbGroup);
  assert.deepEqual(dbGroup.taskIds, ['t3', 't4']);
  assert.deepEqual(
    plan.serialization.mustSerializePairs.map((p) => p.join('+')).sort(),
    ['t1+t2', 't3+t4'],
  );
});

test('claims: a shared claim between dependent tasks is dependency_ordered, not an unresolved conflict', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1', files: ['src/a.js'] }),
      t({ taskId: 't2', branch: 'swarm/t2', files: ['src/a.js'], dependencies: ['t1'] }),
    ],
    agents: allAgents(),
  });
  assert.deepEqual(plan.serialization.mustSerializePairs, []);
  assert.deepEqual(plan.parallelism.mustNotRunInParallelPairs, []);
  const group = plan.serialization.claimGroups.find((g) => g.claim === 'file:src/a.js');
  assert.equal(group.pairs[0].relation, 'dependency_ordered');
  assert.deepEqual(group.pairs[0].preferredOrder, ['t1', 't2']);
  assert.deepEqual(plan.serialization.dependencyOrderedPairs, [{ taskIds: ['t1', 't2'], preferredOrder: ['t1', 't2'] }]);
  assert.deepEqual(plan.parallelism.parallelSafePairs, []);
});

test('claims: blocked tasks are excluded from parallel groups and serialization', () => {
  const plan = run({
    tasks: [
      t({ taskId: 't1', branch: 'swarm/shared' }),
      t({ taskId: 't2', branch: 'swarm/shared' }),
      t({ taskId: 't3', branch: 'swarm/t3' }),
      t({ taskId: 't4', branch: 'swarm/t4' }),
    ],
    agents: allAgents(),
  });
  assert.equal(assignmentOf(plan, 't1').status, 'blocked');
  assert.equal(assignmentOf(plan, 't2').status, 'blocked');
  assert.deepEqual(plan.parallelism.groups, [{ layer: 0, taskIds: ['t3', 't4'] }]);
  assert.deepEqual(plan.parallelism.parallelSafePairs, [['t3', 't4']]);
  assert.deepEqual(plan.serialization.claimGroups, []);
});

test('claims: no claims means no invented conflicts and no serialization requirement', () => {
  const plan = run({
    tasks: [t({ taskId: 't1', branch: 'swarm/t1' }), t({ taskId: 't2', branch: 'swarm/t2' })],
    agents: allAgents(),
  });
  assert.deepEqual(plan.serialization.claimGroups, []);
  assert.deepEqual(plan.serialization.mustSerializePairs, []);
  assert.deepEqual(plan.parallelism.groups, [{ layer: 0, taskIds: ['t1', 't2'] }]);
});

/* ------------------------------------------------------------------------- */
/* Determinism, immutability, no invented history                           */
/* ------------------------------------------------------------------------- */

function richInput() {
  return {
    now: NOW,
    tasks: [
      t({ taskId: 't1', branch: 'swarm/t1', files: ['src/shared.js'] }),
      t({ taskId: 't2', branch: 'swarm/t2', files: ['src/shared.js'], dependencies: ['t1'] }),
      t({ taskId: 't3', branch: 'swarm/t3', claims: ['db:users'], dependencies: ['t1'] }),
    ],
    worktrees: [
      wt({ id: 'wt-one', path: '/w/wt-one', branch: 'swarm/t1' }),
      safeWt(),
    ],
    leases: [
      lease({ id: 'lease-old', ownerId: 'o-old', task: 't-old', worktreeId: 'wt-old', branch: 'swarm/old', expiresAt: ago(HOUR) }),
    ],
    agents: allAgents(),
    branches: [{ name: 'swarm/existing', headSha: SHA_C }],
    policy: {},
  };
}

test('determinism: reversing every input array produces byte-identical JSON', () => {
  const a = richInput();
  const b = richInput();
  b.tasks.reverse();
  b.worktrees.reverse();
  b.leases.reverse();
  b.agents.reverse();
  b.branches.reverse();
  const planA = planWorktreeOwnership(a);
  const planB = planWorktreeOwnership(b);
  assert.equal(JSON.stringify(planA), JSON.stringify(planB));
  assert.equal(planA.assignments.length, 3);
  assert.equal(assignmentOf(planA, 't1').action, 'reuse');
  assert.equal(assignmentOf(planA, 't2').status, 'waiting');
  assert.equal(assignmentOf(planA, 't3').status, 'waiting');
  assert.deepEqual(planA.cleanup.eligible, ['wt-old']);
  assert.deepEqual(planA.serialization.mustSerializePairs, []);
  assert.deepEqual(planA.serialization.dependencyOrderedPairs, [{ taskIds: ['t1', 't2'], preferredOrder: ['t1', 't2'] }]);
  assert.deepEqual(planA.parallelism.groups, [
    { layer: 0, taskIds: ['t1'] },
    { layer: 1, taskIds: ['t2', 't3'] },
  ]);
  assert.deepEqual(planA.parallelism.parallelSafePairs, [['t2', 't3']]);
});

test('immutability: inputs are never mutated, even when deeply frozen; output is deeply frozen', () => {
  const input = richInput();
  const snapshot = JSON.stringify(input);
  const plan = planWorktreeOwnership(input);
  assert.equal(JSON.stringify(input), snapshot);
  const frozenInput = richInput();
  deepFreeze(frozenInput);
  const frozenPlan = planWorktreeOwnership(frozenInput);
  assert.equal(JSON.stringify(frozenPlan), JSON.stringify(plan));
  assert.equal(Object.isFrozen(frozenPlan), true);
  assert.equal(Object.isFrozen(frozenPlan.assignments[0]), true);
  assert.equal(Object.isFrozen(frozenPlan.assignments[0].blockedReasons), true);
  assert.equal(Object.isFrozen(frozenPlan.conflicts), true);
  assert.equal(Object.isFrozen(frozenPlan.cleanup.candidates[0]), true);
  assert.equal(Object.isFrozen(frozenPlan.recovery.suggestions), true);
  assert.equal(Object.isFrozen(frozenPlan.dependencyOrder.layers[0]), true);
  assert.throws(() => { frozenPlan.sideEffects = true; }, TypeError);
  assert.throws(() => { frozenPlan.assignments.push({}); }, TypeError);
});

test('no invented history: conflict records carry only supplied identifiers, never timestamps or previous-owner prose', () => {
  const plan = run({
    tasks: [t({ taskId: 't1', branch: 'swarm/shared' }), t({ taskId: 't2', branch: 'swarm/shared' })],
    agents: allAgents(),
  });
  const conflict = plan.conflicts.find((c) => c.code === 'branch_conflict');
  assert.ok(conflict);
  assert.deepEqual(Object.keys(conflict).sort(), ['branch', 'code', 'leaseIds', 'owners', 'scope', 'taskIds', 'worktreeIds'].sort());
  const text = JSON.stringify(plan.conflicts);
  for (const word of ['history', 'previous', 'detectedAt', 'since', 'prior']) assert.equal(text.includes(word), false);
  assert.equal(plan.autoMerge, false);
});

test('no auto-delete: the report never proposes an applied cleanup and has no execute function', () => {
  const plan = run({ worktrees: [safeWt()] });
  assert.equal(plan.sideEffects, false);
  assert.equal(plan.deletesAnything, false);
  assert.equal(plan.autoMerge, false);
  assert.equal(plan.cleanup.performed, false);
  for (const value of Object.values(plan.cleanup)) assert.notEqual(typeof value, 'function');
  for (const value of Object.values(plan.recovery)) assert.notEqual(typeof value, 'function');
  const text = JSON.stringify(plan);
  assert.equal(text.includes('"deleted":true'), false);
  assert.equal(text.includes('"performed":true'), false);
});

test('warnings: unknown ownership produces bounded, deduplicated, sorted warnings', () => {
  const tasks = [];
  for (let i = 0; i < 10; i += 1) {
    tasks.push(t({ taskId: `x${i}`, branch: `swarm/x${i}`, dependencies: ['ghost'] }));
  }
  const plan = run({ tasks, agents: allAgents(), policy: { maxWarnings: 3 } });
  assert.equal(plan.warnings.length, 3);
  assert.equal(plan.warningCount, 10);
  assert.equal(plan.warningsTruncated, true);
  assert.equal(plan.warningCountsByCode.dependency_missing, 10);
  assert.deepEqual(plan.warnings.map((w) => w.taskId), ['x0', 'x1', 'x2']);
  assert.equal(plan.summary.blockedCount, 10);
});

test('warnings: malformed task records are skipped with a warning instead of crashing', () => {
  const plan = run({
    tasks: [null, { taskId: '   ' }, t(), 'nope'],
    agents: allAgents(),
  });
  assert.deepEqual(plan.assignments.map((a) => a.taskId), ['t1']);
  assert.equal(plan.summary.invalidTaskRecordCount, 3);
  assert.ok(plan.warnings.some((w) => w.code === 'invalid_task_record'));
  assert.equal(plan.summary.taskCount, 4);
});

/* ------------------------------------------------------------------------- */
/* Purity (static)                                                           */
/* ------------------------------------------------------------------------- */

test('purity: the module has zero imports, no clock, no randomness, no timers, no I/O, no process access', () => {
  const sourcePath = fileURLToPath(new URL('../src/worktreeOwnershipPlanner.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/^\s*import\b/m.test(code), false, 'no static import');
  assert.equal(/\bfrom\s+['"]/.test(code), false, 'no from-import');
  assert.equal(/\brequire\s*\(/.test(code), false, 'no require');
  assert.equal(/\bimport\s*\(/.test(code), false, 'no dynamic import');
  for (const forbidden of [
    'Date.now(', 'Math.random(', 'setTimeout(', 'setInterval(', 'setImmediate(',
    'process.', 'child_process', 'node:fs', 'node:net', 'node:crypto', 'node:http',
    'fetch(', 'XMLHttpRequest', 'WebSocket', 'unlink', 'rmSync', 'rmdirSync',
    'execSync', 'spawnSync', 'execFileSync', 'writeFileSync', 'readFileSync',
    'performance.',
  ]) {
    assert.equal(code.includes(forbidden), false, `forbidden token ${forbidden}`);
  }
  assert.equal(/\bnew Date\(\s*\)/.test(code), false, 'no zero-arg Date constructor');
  assert.ok(code.includes('sideEffects: false'));
  assert.ok(code.includes('deletesAnything: false'));
  assert.ok(code.includes('autoMerge: false'));
  assert.ok(code.includes('performed: false'));
});

test('cleanup: an incomplete ownership graph or a detached worktree disables cleanup candidates', () => {
  const graphPlan = run({ worktrees: [safeWt(), null] });
  assert.deepEqual(graphPlan.cleanup.eligible, []);
  assert.ok(graphPlan.cleanup.candidates[0].reasons.includes('ownership_graph_incomplete'));

  const skippedTask = run({
    tasks: [null, t({ taskId: 't-live', branch: 'swarm/live' })],
    worktrees: [safeWt()],
    agents: allAgents(),
  });
  assert.deepEqual(skippedTask.cleanup.eligible, []);
  assert.ok(skippedTask.cleanup.candidates[0].reasons.includes('ownership_graph_incomplete'));

  const detached = run({ worktrees: [safeWt({ branch: undefined })] });
  assert.deepEqual(detached.cleanup.eligible, []);
  assert.ok(detached.cleanup.candidates[0].reasons.includes('branch_unknown'));
});

test('protection: a protected branch or a locked branch record blocks reuse as well as creation', () => {
  const protectedPlan = run({
    tasks: [t({ branch: 'main' })],
    worktrees: [wt({ branch: 'main' })],
    agents: allAgents(),
  });
  assert.deepEqual(assignmentOf(protectedPlan, 't1').blockedReasons, ['branch_protected']);

  const lockedPlan = run({
    tasks: [t()],
    worktrees: [wt()],
    branches: [{ name: 'swarm/t1', locked: true }],
    agents: allAgents(),
  });
  assert.deepEqual(assignmentOf(lockedPlan, 't1').blockedReasons, ['branch_locked']);
});

test('determinism: duplicate worktree records keep a stable order regardless of input order', () => {
  const dupA = wt({ id: 'wt-dup', path: '/w/a' });
  const dupB = wt({ id: 'wt-dup', path: '/w/b' });
  const forward = run({ tasks: [t()], worktrees: [dupA, dupB], agents: allAgents() });
  const backward = run({ tasks: [t()], worktrees: [dupB, dupA], agents: allAgents() });
  assert.equal(JSON.stringify(forward), JSON.stringify(backward));
  assert.equal(assignmentOf(forward, 't1').status, 'blocked');
  assert.ok(assignmentOf(forward, 't1').blockedReasons.includes('worktree_conflict'));
  assert.ok(forward.conflicts.some((c) => c.code === 'duplicate_worktree_id'));
  assert.deepEqual(forward.cleanup.eligible, []);
});

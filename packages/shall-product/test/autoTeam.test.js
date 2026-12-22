import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_TEAM_ROLES, ROLE_CAPABILITIES, ROLE_DEFINITIONS, ROLE_LABELS, WORKFLOW_KINDS,
  DEFAULT_TEAM_ENVELOPE, HANDOFF_REQUIRED_FIELDS, WRITE_TOOLS,
  AutoTeamError,
  createWorkspaceTeamConfig, updateWorkspaceTeamConfig, validateWorkspaceTeamConfig,
  buildTeamPlan, validatePlan, editPlan, updatePlanTask, assignPlan, activatePlan,
  validateDependencyGraph, topologicalLevels, schedulePlan,
  createOwnershipState, grantOwnership, revokeOwnership, transferOwnership,
  hasWriteAuthority, assertWriteAuthority, ownershipToken,
  issueHandoff, validateHandoff, assertValidHandoff,
  redactSecrets, findSecretPaths,
  requiresIndependentReview, openReview, addFinding, resolveFinding, resubmitReview, decideReview,
  normalizeClaimPath, summarizeErrors,
} from '../src/autoTeam.js';

const AT = '2026-12-22T10:00:00.000Z';
const OWNER = { id: 'owner', kind: 'owner' };
const PLANNER = { id: 'planner-1', kind: 'agent' };
const clone = (value) => JSON.parse(JSON.stringify(value));
const codeOf = (expected) => (error) => {
  assert.ok(error instanceof AutoTeamError, `expected AutoTeamError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, expected, `unexpected error code: ${error.code} (${error.message})`);
  return true;
};

const ENVELOPE = Object.freeze({
  maxParallel: 3,
  maxParallelPerRole: null,
  maxParallelPerOwner: null,
  maxEstimatedCost: 20,
  allowedTools: ['read', 'search', 'edit', 'write', 'test'],
  maxDelegationDepth: 2,
  maxRepairCycles: 2,
});

function task(id, overrides = {}) {
  return {
    id,
    title: `Task ${id}`,
    role: 'implementer',
    deliverable: `Deliverable ${id}`,
    allowedFiles: [`src/${id}.js`],
    writeFiles: [`src/${id}.js`],
    allowedTools: ['read', 'edit', 'test'],
    estimatedCost: 2,
    deadline: '2026-12-31',
    test: `test/${id}.test.js`,
    stopCondition: 'the named test passes and no file outside the scope changed',
    ...overrides,
  };
}

function buildPlan(tasks, overrides = {}) {
  return buildTeamPlan({
    planId: 'plan-1',
    workspaceId: 'ws-1',
    goal: 'Ship the Auto Team plan',
    template: 'manual',
    envelope: ENVELOPE,
    tasks,
    at: AT,
    ...overrides,
  });
}

const AGENTS = [
  { id: 'deepseek-dev', provider: 'deepseek', capabilities: ['implementation', 'javascript'] },
  { id: 'claude-dev', provider: 'claude', capabilities: ['implementation', 'javascript', 'review', 'research'] },
  { id: 'kimi-researcher', provider: 'kimi', capabilities: ['research'] },
];

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

test('workspace templates: manual + automatic roles, per-workspace isolation, optional workflow refs', () => {
  assert.deepEqual(AUTO_TEAM_ROLES, ['planner', 'implementer', 'researcher', 'qa', 'reviewer', 'challenger', 'integrator']);
  assert.deepEqual(Object.keys(ROLE_CAPABILITIES).sort(), [...AUTO_TEAM_ROLES].sort());
  assert.equal(ROLE_LABELS.qa, 'QA');
  assert.equal(ROLE_LABELS.challenger, 'Challenger');
  for (const role of AUTO_TEAM_ROLES) {
    assert.ok(ROLE_DEFINITIONS[role].capability);
    assert.equal(ROLE_CAPABILITIES[role], ROLE_DEFINITIONS[role].capability);
  }

  const a = createWorkspaceTeamConfig({ workspaceId: 'ws-a' });
  assert.deepEqual(a.templates.manual.roles, [...AUTO_TEAM_ROLES]);
  assert.equal(a.templates.manual.id, 'manual');
  assert.equal(a.templates.manual.mode, 'manual');
  assert.equal(a.templates.automatic.id, 'automatic');
  assert.equal(a.templates.automatic.mode, 'automatic');
  assert.deepEqual(a.workflows, []);
  assert.equal(a.workspaceId, 'ws-a');

  const custom = createWorkspaceTeamConfig({
    workspaceId: 'ws-b',
    manual: { roles: ['implementer', 'reviewer'] },
    automatic: { roles: ['planner', 'implementer', 'qa', 'reviewer'] },
    workflows: [
      { id: 'autonomous_cto', ref: 'workflows/cto-v1' },
      { id: 'ai_council', ref: 'workflows/council-v2', enabled: false },
      { id: 'night_shift', ref: 'workflows/night-shift-v1' },
    ],
  });
  assert.deepEqual(custom.templates.manual.roles, ['implementer', 'reviewer']);
  assert.deepEqual(custom.templates.automatic.roles, ['planner', 'implementer', 'qa', 'reviewer']);
  assert.deepEqual(custom.workflows.map((w) => w.id), ['autonomous_cto', 'ai_council', 'night_shift']);
  assert.equal(custom.workflows[1].enabled, false);
  // Workspace isolation: changing ws-b does not touch ws-a.
  assert.deepEqual(a.templates.manual.roles, [...AUTO_TEAM_ROLES]);
  assert.deepEqual(a.workflows, []);

  const updated = updateWorkspaceTeamConfig(custom, { manual: { roles: ['implementer'] } });
  assert.deepEqual(updated.templates.manual.roles, ['implementer']);
  assert.deepEqual(custom.templates.manual.roles, ['implementer', 'reviewer'], 'input config not mutated');
  assert.equal(updated.templates.automatic.roles.length, 4);
  assert.throws(() => updateWorkspaceTeamConfig(custom, { workspaceId: 'ws-z' }), codeOf('workspace/id-immutable'));
  assert.throws(() => createWorkspaceTeamConfig({ workspaceId: '' }), codeOf('workspace/id-required'));
  assert.throws(() => createWorkspaceTeamConfig({ workspaceId: 'x', workflows: [{ id: 'skynet', ref: 'r' }] }), codeOf('workflow/unknown'));
  assert.throws(() => createWorkspaceTeamConfig({ workspaceId: 'x', workflows: [{ id: 'night_shift', ref: '' }] }), codeOf('workflow/ref-required'));
  assert.throws(() => createWorkspaceTeamConfig({ workspaceId: 'x', manual: { roles: ['wizard'] } }), codeOf('template/unknown-role'));
  assert.equal(validateWorkspaceTeamConfig(a).length, 0);
  assert.ok(validateWorkspaceTeamConfig({ ...a, workspaceId: '' }).length > 0);
});

test('manual vs automatic templates: role inference only in automatic; per-workspace manual role ceiling is enforced', () => {
  const config = createWorkspaceTeamConfig({
    workspaceId: 'ws-b',
    manual: { roles: ['implementer', 'reviewer'] },
    workflows: [{ id: 'night_shift', ref: 'workflows/night-shift-v1' }],
  });

  // Manual: role is mandatory; a role outside the workspace manual template is refused.
  assert.throws(() => buildPlan([task('t1', { role: undefined })], { workspaceId: 'ws-b', workspaceConfig: config, template: 'manual' }), codeOf('plan/task-role-required'));
  assert.throws(() => buildPlan([task('t1', { role: 'researcher' })], { workspaceId: 'ws-b', workspaceConfig: config, template: 'manual' }), codeOf('plan/role-not-in-template'));

  // Automatic: missing role is inferred from kind, and workspace workflow refs flow into the plan.
  const auto = buildTeamPlan({
    planId: 'plan-auto', workspaceId: 'ws-b', goal: 'Automatic team', template: 'automatic',
    workspaceConfig: config, envelope: ENVELOPE, at: AT,
    tasks: [
      task('r1', { role: undefined, kind: 'research', allowedFiles: [], writeFiles: [], allowedTools: ['read'] }),
      task('q1', { role: undefined, kind: 'test', allowedFiles: [], writeFiles: [], allowedTools: ['read', 'test'] }),
      task('i1', { role: undefined }),
      task('c1', { role: undefined, kind: 'challenge', allowedFiles: [], writeFiles: [], allowedTools: ['read'] }),
    ],
  });
  assert.equal(auto.template.mode, 'automatic');
  assert.deepEqual(auto.tasks.map((t) => t.role), ['researcher', 'qa', 'implementer', 'challenger']);
  assert.deepEqual(auto.workflows, [{ id: 'night_shift', ref: 'workflows/night-shift-v1', enabled: true }]);
  assert.equal(auto.status, 'draft');
  // Explicit workflow refs may also be passed without a workspace config.
  const withRefs = buildPlan([task('t1')], { workflows: WORKFLOW_KINDS.map((id) => ({ id, ref: `wf/${id}` })) });
  assert.deepEqual(withRefs.workflows.map((w) => w.id), ['autonomous_cto', 'ai_council', 'night_shift']);
  assert.ok(validatePlan(withRefs).ok);
  // A workspace config from a different workspace is refused.
  assert.throws(() => buildPlan([task('t1')], { workspaceId: 'ws-other', workspaceConfig: config, template: 'manual' }), codeOf('workspace/mismatch'));
});

// ---------------------------------------------------------------------------
// Task fields and envelope
// ---------------------------------------------------------------------------

test('every task carries deliverable, allowed files/tools, estimated cost, deadline, test, owner and stop condition', () => {
  const plan = buildPlan([
    task('t1', { allowedTools: ['read', 'edit'], allowedFiles: ['src/t1.js'], writeFiles: ['src/t1.js'] }),
    task('t2', { allowedTools: ['read'], allowedFiles: [], writeFiles: [] }),
  ]);
  assert.equal(plan.status, 'draft');
  assert.equal(plan.revision, 1);
  assert.equal(plan.tasks[0].owner, null, 'owner is assigned before activation, not invented at build time');
  for (const t of plan.tasks) {
    assert.equal(typeof t.deliverable, 'string');
    assert.ok(Array.isArray(t.allowedFiles));
    assert.ok(Array.isArray(t.allowedTools));
    assert.equal(typeof t.estimatedCost, 'number');
    assert.ok(t.deadline);
    assert.ok(t.test);
    assert.ok(t.stopCondition);
  }
  assert.ok(validatePlan(plan).ok);

  const missing = [
    ['deliverable', 'plan/task-deliverable-required'],
    ['allowedFiles', 'plan/task-allowed-files-required'],
    ['allowedTools', 'plan/task-allowed-tools-required'],
    ['estimatedCost', 'plan/task-estimated-cost-required'],
    ['deadline', 'plan/task-deadline-required'],
    ['test', 'plan/task-test-required'],
    ['stopCondition', 'plan/task-stop-condition-required'],
  ];
  for (const [field, code] of missing) {
    const bad = task('bad');
    delete bad[field];
    assert.throws(() => buildPlan([bad]), codeOf(code), `missing ${field}`);
  }
  assert.throws(() => buildPlan([task('bad', { estimatedCost: -1 })]), codeOf('plan/task-estimated-cost-required'));
  assert.throws(() => buildPlan([task('bad', { allowedTools: ['read', 'deploy'] })]), codeOf('plan/tool-not-allowed'));
  assert.throws(() => buildPlan([task('bad', { writeFiles: ['other/x.js'] })]), codeOf('plan/write-outside-allowed-files'));
  assert.throws(() => buildPlan([task('bad', { allowedFiles: [], writeFiles: [], allowedTools: ['read', 'write'] })]), codeOf('plan/write-scope-required'));
  assert.throws(() => buildPlan([task('bad', { delegationDepth: 3 })]), codeOf('plan/delegation-depth-exceeded'));
  assert.throws(() => buildPlan([task('a', { estimatedCost: 11 }), task('b', { estimatedCost: 11 })]), codeOf('plan/cost-exceeds-envelope'));
  assert.throws(() => buildPlan([task('a'), task('a')]), codeOf('plan/duplicate-task-id'));
});

test('default envelope is read-only, zero-spend and no-delegation; the planning envelope is not an execution grant', () => {
  assert.deepEqual([...DEFAULT_TEAM_ENVELOPE.allowedTools], ['read', 'search']);
  assert.equal(DEFAULT_TEAM_ENVELOPE.maxEstimatedCost, 0);
  assert.equal(DEFAULT_TEAM_ENVELOPE.maxDelegationDepth, 0);
  assert.ok(DEFAULT_TEAM_ENVELOPE.allowedTools.includes('read'));
  // A write task needs an explicit owner-approved envelope; the default refuses it.
  assert.throws(() => buildPlan([task('t1')], { envelope: undefined }), codeOf('plan/tool-not-allowed'));
  // A read-only, zero-cost task is fine under the safe default.
  const readOnly = buildTeamPlan({
    planId: 'plan-read', workspaceId: 'ws-1', goal: 'Read only', template: 'manual', at: AT,
    tasks: [task('t1', { allowedFiles: [], writeFiles: [], allowedTools: ['read'], estimatedCost: 0 })],
  });
  assert.equal(readOnly.envelope.maxEstimatedCost, 0);
  assert.equal(readOnly.envelope.maxDelegationDepth, 0);
  assert.ok(validatePlan(readOnly).ok);
  assert.throws(() => buildPlan([task('t1')], { envelope: 'not-an-object' }), codeOf('envelope/invalid'));
  assert.throws(() => buildPlan([task('t1')], { envelope: { ...ENVELOPE, maxParallel: 0 } }), codeOf('envelope/max-parallel'));
});

// ---------------------------------------------------------------------------
// Planner edit before activation, permission escalation refused
// ---------------------------------------------------------------------------

test('planner can edit a draft before activation; revision bumps and inputs are not mutated; activation freezes the plan', () => {
  const draft = buildPlan([task('t1'), task('t2', { dependsOn: ['t1'] })]);
  const draftSnapshot = JSON.stringify(draft);

  const edited = updatePlanTask(draft, 't1', { deliverable: 'Rewrite the deliverable', allowedFiles: ['src/t1.js', 'src/t1-extra.js'], writeFiles: ['src/t1.js'] }, { actor: PLANNER, at: AT });
  assert.equal(edited.revision, 2);
  assert.equal(edited.status, 'draft');
  assert.equal(edited.tasks[0].deliverable, 'Rewrite the deliverable');
  assert.equal(edited.tasks[1].deliverable, 'Deliverable t2');
  assert.equal(edited.updatedBy, 'planner-1');
  assert.equal(edited.history.at(-1).action, 'edited');
  assert.equal(edited.history.at(-1).actorKind, 'agent');
  assert.equal(JSON.stringify(draft), draftSnapshot, 'original draft is untouched');

  const replanned = editPlan(edited, { goal: 'Ship Auto Team v2', complexity: 'complex', tasks: [...edited.tasks, task('t3', { dependsOn: ['t1'] })] }, { actor: PLANNER, at: AT });
  assert.equal(replanned.revision, 3);
  assert.equal(replanned.goal, 'Ship Auto Team v2');
  assert.equal(replanned.complexity, 'complex');
  assert.equal(replanned.tasks.length, 3);
  assert.ok(validatePlan(replanned).ok);

  // Unknown patch fields and task ids are rejected.
  assert.throws(() => editPlan(draft, { nonsense: true }, { actor: PLANNER }), codeOf('plan/invalid-edit'));
  assert.throws(() => updatePlanTask(draft, 'missing', { title: 'x' }, { actor: PLANNER }), codeOf('plan/task-not-found'));
  assert.throws(() => editPlan(draft, { goal: 'x' }, {}), codeOf('plan/actor-required'));

  // Assign + activate. Only the owner may activate; draft edits stop working afterwards.
  const assigned = assignPlan(replanned, { agents: AGENTS, at: AT, actor: { id: 'coordinator', kind: 'agent' } });
  assert.equal(assigned.unassigned.length, 0);
  assert.ok(assigned.plan.tasks.every((t) => typeof t.owner === 'string'));
  const active = activatePlan(assigned.plan, { actor: OWNER, at: AT });
  assert.equal(active.status, 'active');
  assert.equal(active.activation.by, 'owner');
  assert.equal(active.revision, assigned.plan.revision + 1);
  assert.throws(() => editPlan(active, { goal: 'late change' }, { actor: OWNER }), codeOf('plan/not-draft'));
  assert.throws(() => assignPlan(active, { agents: AGENTS }), codeOf('plan/not-draft'));
  assert.throws(() => activatePlan(active, { actor: OWNER }), codeOf('plan/not-draft'));
  assert.throws(() => activatePlan(assigned.plan, { actor: PLANNER }), codeOf('plan/activation-requires-owner'));

  // Activation needs every task to have an owner.
  assert.throws(() => activatePlan(replanned, { actor: OWNER }), codeOf('plan/task-owner-required'));
});

test('no agent can raise its own permissions, spend ceiling or delegation depth; the owner may amend the envelope', () => {
  const draft = buildPlan([task('t1')]);
  const before = JSON.stringify(draft);
  const escalateEnvelope = { ...ENVELOPE, maxEstimatedCost: 999, allowedTools: [...ENVELOPE.allowedTools, 'deploy'], maxDelegationDepth: 5, maxParallel: 8, maxRepairCycles: 10 };

  assert.throws(() => editPlan(draft, { envelope: escalateEnvelope }, { actor: PLANNER }), codeOf('plan/permission-escalation'));
  assert.throws(() => editPlan(draft, { workflows: [{ id: 'night_shift', ref: 'wf' }] }, { actor: PLANNER }), codeOf('plan/permission-escalation'));
  assert.throws(() => updatePlanTask(draft, 't1', { estimatedCost: 100 }, { actor: PLANNER }), codeOf('plan/cost-exceeds-envelope'));
  assert.throws(() => updatePlanTask(draft, 't1', { allowedTools: ['read', 'edit', 'test', 'deploy'] }, { actor: PLANNER }), codeOf('plan/tool-not-allowed'));
  assert.throws(() => updatePlanTask(draft, 't1', { delegationDepth: 3 }, { actor: PLANNER }), codeOf('plan/delegation-depth-exceeded'));
  assert.equal(JSON.stringify(draft), before, 'rejected edits leave the plan untouched');

  // Even an agent editing through the low-level path is re-validated against the frozen envelope.
  const sneaky = clone(draft);
  sneaky.tasks[0].estimatedCost = 500;
  assert.equal(validatePlan(sneaky).ok, false);
  assert.ok(validatePlan(sneaky).errors.some((e) => e.code === 'plan/cost-exceeds-envelope'));

  // The owner (human) may raise the envelope before activation.
  const raised = editPlan(draft, { envelope: { ...ENVELOPE, maxEstimatedCost: 50, allowedTools: [...ENVELOPE.allowedTools, 'deploy'], maxDelegationDepth: 4 } }, { actor: OWNER, at: AT });
  assert.equal(raised.envelope.maxEstimatedCost, 50);
  assert.equal(raised.envelope.maxDelegationDepth, 4);
  assert.equal(raised.revision, draft.revision + 1);
  // And then an agent may use the newly approved tool — but not raise the envelope further.
  const withDeploy = updatePlanTask(raised, 't1', { allowedTools: ['read', 'edit', 'test', 'deploy'] }, { actor: PLANNER, at: AT });
  assert.ok(withDeploy.tasks[0].allowedTools.includes('deploy'));
  assert.throws(() => editPlan(withDeploy, { envelope: { ...withDeploy.envelope, maxEstimatedCost: 51 } }, { actor: PLANNER }), codeOf('plan/permission-escalation'));
});

// ---------------------------------------------------------------------------
// Dependency graph
// ---------------------------------------------------------------------------

test('dependency graph: topological levels, deterministic order, unknown/self/duplicate and cycle diagnostics', () => {
  const tasks = [
    task('a'),
    task('b', { dependsOn: ['a'] }),
    task('c', { dependsOn: ['a'] }),
    task('d', { dependsOn: ['b', 'c'] }),
    task('e', { dependsOn: ['d'] }),
  ];
  const graph = validateDependencyGraph(tasks);
  assert.equal(graph.ok, true);
  assert.deepEqual(graph.levels, [['a'], ['b', 'c'], ['d'], ['e']]);
  assert.deepEqual(graph.order, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(topologicalLevels(tasks), { levels: graph.levels, order: graph.order });
  assert.deepEqual(validateDependencyGraph(tasks), graph, 'deterministic repeated call');

  const unknown = validateDependencyGraph([task('a', { dependsOn: ['nope'] })]);
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.errors.map((e) => e.code), ['dependency/unknown-dependency']);
  assert.equal(unknown.errors[0].dependencyId, 'nope');

  const self = validateDependencyGraph([task('a', { dependsOn: ['a'] })]);
  assert.equal(self.ok, false);
  assert.ok(self.errors.some((e) => e.code === 'dependency/self-dependency'));

  const duplicate = validateDependencyGraph([task('a'), task('a')]);
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((e) => e.code === 'dependency/duplicate-id'));

  const cyclic = validateDependencyGraph([
    task('a', { dependsOn: ['c'] }),
    task('b', { dependsOn: ['a'] }),
    task('c', { dependsOn: ['b'] }),
  ]);
  assert.equal(cyclic.ok, false);
  const cycleError = cyclic.errors.find((e) => e.code === 'dependency/cycle');
  assert.ok(cycleError);
  assert.deepEqual(cycleError.cycle, ['a', 'c', 'b', 'a']);
  assert.equal(cycleError.cycle[0], cycleError.cycle.at(-1));
  assert.throws(() => topologicalLevels(cyclic.tasks ?? [task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })]), codeOf('dependency/cycle'));
  assert.throws(() => buildPlan([task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })]), codeOf('dependency/cycle'));

  // Write conflicts are reported (not fatal): the scheduler serialises them.
  const conflict = validateDependencyGraph([
    task('x', { allowedFiles: ['src/shared'], writeFiles: ['src/shared'] }),
    task('y', { allowedFiles: ['src/shared/a.js'], writeFiles: ['src/shared/a.js'] }),
  ]);
  assert.equal(conflict.ok, true);
  assert.equal(conflict.writeConflicts.length, 1);
  assert.deepEqual(conflict.writeConflicts[0].tasks, ['x', 'y']);
  assert.deepEqual(conflict.writeConflicts[0].paths, ['src/shared']);
});

// ---------------------------------------------------------------------------
// Scheduling: exclusive write claims, caps, simple plans
// ---------------------------------------------------------------------------

test('independent tasks run in parallel, but tasks sharing any write file are serialised with exclusive path claims', () => {
  const plan = buildPlan([
    task('t1', { allowedFiles: ['src/a.js'], writeFiles: ['src/a.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
    task('t2', { allowedFiles: ['./src/a.js'], writeFiles: ['src/a.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
    task('t3', { allowedFiles: ['src/c.js'], writeFiles: ['src/c.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
  ]);
  const schedule = schedulePlan(plan);
  assert.equal(schedule.schema, 'shall.autoteam.schedule.v1');
  assert.deepEqual(schedule.waves.map((w) => w.tasks), [['t1', 't3'], ['t2']]);
  assert.equal(schedule.order.length, 3);
  // No wave ever contains two claims on the same path.
  for (const wave of schedule.waves) {
    const claimed = wave.claims.flatMap((c) => c.paths);
    assert.equal(new Set(claimed).size, claimed.length, `wave ${wave.index} claims a path twice`);
  }
  assert.deepEqual(schedule.waves[0].claims, [
    { taskId: 't1', paths: ['src/a.js'] },
    { taskId: 't3', paths: ['src/c.js'] },
  ]);
  const shared = schedule.deferred.find((d) => d.taskId === 't2' && d.reason === 'shared_write');
  assert.ok(shared);
  assert.deepEqual(shared.blockedBy, ['t1']);
  assert.deepEqual(shared.paths, ['src/a.js']);
  assert.equal(shared.wave, 0);
  // Repeatable.
  assert.deepEqual(schedulePlan(plan), schedule);

  // Directory/file overlap is a conflict too (allowedFiles are files or directory prefixes).
  const dirPlan = buildPlan([
    task('d1', { allowedFiles: ['src'], writeFiles: ['src'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
    task('d2', { allowedFiles: ['src/deep/file.js'], writeFiles: ['src/deep/file.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
  ]);
  assert.deepEqual(schedulePlan(dirPlan).waves.map((w) => w.tasks), [['d1'], ['d2']]);

  // Only writeFiles are exclusive: a wider allowedFiles directory does not block a disjoint write.
  const scoped = buildPlan([
    task('s1', { allowedFiles: ['src'], writeFiles: ['src/a.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
    task('s2', { allowedFiles: ['src/b.js'], writeFiles: ['src/b.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
  ]);
  assert.deepEqual(schedulePlan(scoped).waves.map((w) => w.tasks), [['s1', 's2']]);

  // Dependencies still add ordering on top of exclusive claims.
  const ordered = buildPlan([
    task('o1', { allowedFiles: ['src/a.js'], writeFiles: ['src/a.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
    task('o2', { allowedFiles: ['src/a.js'], writeFiles: ['src/a.js'], allowedTools: ['read', 'edit'], estimatedCost: 1, dependsOn: ['o1'] }),
    task('o3', { allowedFiles: ['src/b.js'], writeFiles: ['src/b.js'], allowedTools: ['read', 'edit'], estimatedCost: 1 }),
  ]);
  const os = schedulePlan(ordered);
  assert.deepEqual(os.waves.map((w) => w.tasks), [['o1', 'o3'], ['o2']]);
  assert.deepEqual(os.waves.flatMap((w) => w.tasks).sort(), ['o1', 'o2', 'o3']);
});

test('parallelism caps: global, per-role and per-owner; dependencies are never scheduled early', () => {
  const four = [task('a'), task('b'), task('c'), task('d')];
  const capped = buildPlan(four, { envelope: { ...ENVELOPE, maxParallel: 2 } });
  const s = schedulePlan(capped);
  assert.equal(s.maxParallel, 2);
  assert.deepEqual(s.waves.map((w) => w.tasks.length), [2, 2]);
  assert.equal(s.deferred.filter((d) => d.reason === 'max_parallel').length, 2);
  assert.deepEqual(s.order, ['a', 'b', 'c', 'd']);

  const perRole = buildPlan([
    task('i1'), task('i2'), task('q1', { role: 'qa' }),
  ], { envelope: { ...ENVELOPE, maxParallel: 3, maxParallelPerRole: { implementer: 1 } } });
  const rs = schedulePlan(perRole);
  assert.deepEqual(rs.waves.map((w) => w.tasks), [['i1', 'q1'], ['i2']]);
  const roleDeferred = rs.deferred.find((d) => d.taskId === 'i2');
  assert.equal(roleDeferred.reason, 'role_cap');

  const perOwner = buildPlan([
    task('o1', { owner: 'agent-a' }),
    task('o2', { owner: 'agent-a' }),
    task('o3', { owner: 'agent-b' }),
  ], { envelope: { ...ENVELOPE, maxParallel: 3, maxParallelPerOwner: 1 } });
  const os = schedulePlan(perOwner);
  assert.deepEqual(os.waves.map((w) => w.tasks), [['o1', 'o3'], ['o2']]);
  assert.equal(os.deferred.find((d) => d.taskId === 'o2').reason, 'owner_cap');

  const numericRole = buildPlan([task('i1'), task('i2')], { envelope: { ...ENVELOPE, maxParallel: 3, maxParallelPerRole: 1 } });
  assert.deepEqual(schedulePlan(numericRole).waves.map((w) => w.tasks.length), [1, 1]);

  // A dependency never lands in the same wave as its prerequisite, even when caps allow it.
  const dep = buildPlan([
    task('x1'), task('x2', { dependsOn: ['x1'] }), task('x3'),
  ], { envelope: { ...ENVELOPE, maxParallel: 3 } });
  const ds = schedulePlan(dep);
  assert.ok(ds.waves[0].tasks.includes('x1'));
  assert.ok(!ds.waves[0].tasks.includes('x2'));
  assert.ok(ds.waves[1].tasks.includes('x2'));

  assert.throws(() => schedulePlan({ ...capped, tasks: [{ ...capped.tasks[0], dependsOn: ['missing'] }] }), codeOf('dependency/unknown-dependency'));
});

test('simple plans avoid unnecessary parallel calls; standard plans with room run independent tasks together', () => {
  const tasks = [task('s1'), task('s2'), task('s3')];
  const simple = buildPlan(tasks, { complexity: 'simple', envelope: { ...ENVELOPE, maxParallel: 3 } });
  const ss = schedulePlan(simple);
  assert.equal(simple.complexity, 'simple');
  assert.equal(ss.simple, true);
  assert.equal(ss.maxParallel, 1);
  assert.equal(ss.configuredMaxParallel, 3);
  assert.deepEqual(ss.waves.map((w) => w.tasks), [['s1'], ['s2'], ['s3']]);
  assert.ok(ss.deferred.every((d) => d.reason === 'max_parallel'));

  const standard = buildPlan(tasks, { complexity: 'standard', envelope: { ...ENVELOPE, maxParallel: 3 } });
  const st = schedulePlan(standard);
  assert.equal(st.simple, false);
  assert.equal(st.maxParallel, 3);
  assert.deepEqual(st.waves.map((w) => w.tasks), [['s1', 's2', 's3']]);
  assert.equal(st.waves.length, 1);

  // One task is not artificially serialised further.
  const single = buildPlan([task('only')], { complexity: 'simple' });
  assert.equal(schedulePlan(single).waves.length, 1);
});

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------

test('assignment is capability-based and prefers DeepSeek for implementer tasks when eligible', () => {
  const draft = buildPlan([
    task('t1', { allowedTools: ['read', 'edit'], estimatedCost: 1 }),
    task('t2', { allowedTools: ['read', 'edit'], estimatedCost: 1, requiredCapabilities: ['javascript'] }),
    task('t3', { role: 'researcher', allowedFiles: [], writeFiles: [], allowedTools: ['read'], estimatedCost: 1 }),
  ]);
  const result = assignPlan(draft, { agents: AGENTS, at: AT });
  assert.equal(result.unassigned.length, 0);
  const byTask = Object.fromEntries(result.assignments.map((a) => [a.taskId, a]));
  // Both t1 and t2 are eligible for both implementer agents; DeepSeek is preferred even though claude-dev lists more capabilities.
  assert.equal(result.plan.tasks.find((t) => t.id === 't1').owner, 'deepseek-dev');
  assert.equal(result.plan.tasks.find((t) => t.id === 't2').owner, 'deepseek-dev');
  assert.equal(byTask.t1.provider, 'deepseek');
  assert.match(byTask.t1.reason, /DeepSeek preferred for implementer/);
  assert.deepEqual(result.plan.tasks.find((t) => t.id === 't1').assignment.matchedCapabilities, ['implementation']);
  // Non-implementer roles are not DeepSeek-biased: more capabilities / deterministic id tie-break decides.
  assert.equal(result.plan.tasks.find((t) => t.id === 't3').owner, 'claude-dev');
  assert.equal(result.plan.revision, draft.revision + 1);
  assert.equal(result.plan.status, 'draft');
  assert.equal(draft.tasks[0].owner, null, 'input plan not mutated');
  // Assignment never expands the task permission scope.
  assert.deepEqual(result.plan.tasks.map((t) => t.allowedTools), draft.tasks.map((t) => t.allowedTools));

  // Unavailable DeepSeek -> the eligible Claude agent is chosen.
  const noDs = AGENTS.map((a) => (a.id === 'deepseek-dev' ? { ...a, available: false } : a));
  const fallback = assignPlan(draft, { agents: noDs, at: AT });
  assert.equal(fallback.plan.tasks.find((t) => t.id === 't1').owner, 'claude-dev');

  // DeepSeek without the demanded capability is not eligible for t2.
  const dsNoJs = AGENTS.map((a) => (a.id === 'deepseek-dev' ? { ...a, capabilities: ['implementation'] } : a));
  const noJs = assignPlan(draft, { agents: dsNoJs, at: AT });
  assert.equal(noJs.plan.tasks.find((t) => t.id === 't1').owner, 'deepseek-dev');
  assert.equal(noJs.plan.tasks.find((t) => t.id === 't2').owner, 'claude-dev');

  // Deterministic repeated assignment (no revision bump when nothing changed).
  const again = assignPlan(result.plan, { agents: AGENTS, at: AT });
  assert.equal(again.plan.revision, result.plan.revision);
  assert.equal(again.unassigned.length, 0);
  assert.deepEqual(again.assignments, result.assignments);
});

test('assignment refuses agents whose existing tools/cost limit/delegation depth/role cannot cover the task', () => {
  const base = { maxEstimatedCost: 20, maxDelegationDepth: 2, maxParallel: 3, allowedTools: ['read', 'edit', 'test'] };
  const single = (over = {}) => buildPlan([task('t1', { allowedTools: ['read', 'edit'], ...over })], { envelope: { ...ENVELOPE, ...base } });

  // Existing tools do not cover edit.
  let r = assignPlan(single(), { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['implementation'], tools: ['read'] }] });
  assert.equal(r.assignments.length, 0);
  assert.deepEqual(r.unassigned, [{ taskId: 't1', role: 'implementer', requiredCapabilities: ['implementation'], reason: 'no_eligible_agent' }]);
  assert.equal(r.plan.tasks[0].owner, null);

  // Agent cost limit under the task estimate.
  r = assignPlan(single(), { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['implementation'], costLimit: 1 }] });
  assert.equal(r.unassigned.length, 1);

  // Agent cannot be pushed below its declared delegation depth.
  const deep = single({ delegationDepth: 1 });
  r = assignPlan(deep, { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['implementation'], maxDelegationDepth: 0 }] });
  assert.equal(r.unassigned.length, 1);
  r = assignPlan(deep, { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['implementation'], maxDelegationDepth: 1 }] });
  assert.equal(r.unassigned.length, 0);

  // Role list excludes implementer.
  r = assignPlan(single(), { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['implementation'], roles: ['researcher'] }] });
  assert.equal(r.unassigned.length, 1);

  // Missing capability.
  r = assignPlan(single(), { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['research'] }] });
  assert.equal(r.unassigned.length, 1);

  // An agent whose tools cover the task and no other limit applies is eligible.
  r = assignPlan(single(), { agents: [{ id: 'a1', provider: 'deepseek', capabilities: ['implementation'], tools: ['read', 'edit'], costLimit: 2, maxDelegationDepth: 0 }] });
  assert.equal(r.unassigned.length, 0);
  assert.equal(r.plan.tasks[0].owner, 'a1');

  assert.throws(() => assignPlan(single(), { agents: [] }), codeOf('assignment/agents-required'));
  assert.throws(() => assignPlan(single(), { agents: [{ id: 'x' }, { id: 'x' }] }), codeOf('assignment/duplicate-agent'));
});

// ---------------------------------------------------------------------------
// Ownership + handoff
// ---------------------------------------------------------------------------

function handoffFixture() {
  let plan = buildPlan([
    task('t1', {
      owner: 'worker-a', allowedFiles: ['src/a.js', 'src/a.test.js'], writeFiles: ['src/a.js'],
      allowedTools: ['read', 'edit', 'test'], estimatedCost: 1,
    }),
  ], { planId: 'plan-handoff' });
  plan = activatePlan(plan, { actor: OWNER, at: AT });
  const state0 = createOwnershipState({ planId: plan.id });
  const granted = grantOwnership(state0, { owner: 'worker-a', resources: ['src/a.js'], at: AT });
  return { plan, ownership: granted.state, oldToken: granted.grants[0].token, oldEpoch: granted.grants[0].epoch };
}

function handoffInput(fixture, overrides = {}) {
  return {
    plan: fixture.plan,
    taskId: 't1',
    from: 'worker-a',
    to: 'worker-b',
    ownership: fixture.ownership,
    baseCommit: '4e47830abcdef1234567890',
    changedFiles: ['src/a.js'],
    acceptedDecisions: [{ id: 'd1', decision: 'Keep the pure module deterministic' }],
    evidence: [{ kind: 'test', command: 'npm test --workspace @shall/shall-product', result: 'pass' }],
    outstandingQuestions: ['Should the integrator re-run the browser suite?'],
    nextStep: 'Implement the remaining branch in src/a.js and rerun test/a.test.js',
    at: AT,
    ...overrides,
  };
}

test('ownership epoch/token: transfer invalidates the previous worker before the new worker may write', () => {
  const f = handoffFixture();
  assert.equal(f.ownership.epoch, 1);
  assert.equal(hasWriteAuthority(f.ownership, { owner: 'worker-a', resource: 'src/a.js', token: f.oldToken }), true);
  assert.equal(hasWriteAuthority(f.ownership, { owner: 'worker-a', resource: 'src/a.js', token: f.oldToken, epoch: 1 }), true);
  assert.equal(hasWriteAuthority(f.ownership, { owner: 'worker-b', resource: 'src/a.js', token: f.oldToken }), false);
  assert.equal(hasWriteAuthority(f.ownership, { owner: 'worker-a', resource: 'src/other.js', token: f.oldToken }), false);
  assert.throws(() => assertWriteAuthority(f.ownership, { owner: 'worker-b', resource: 'src/a.js', token: f.oldToken }), codeOf('ownership/stale-token'));

  const issued = issueHandoff(handoffInput(f));
  assert.equal(issued.ownership.epoch, 2);
  assert.equal(issued.handoff.ownershipEpoch, 2);
  const grant = issued.handoff.resourceOwnership[0];
  assert.deepEqual({ resource: grant.resource, owner: grant.owner, epoch: grant.epoch }, { resource: 'src/a.js', owner: 'worker-b', epoch: 2 });
  assert.equal(grant.token, ownershipToken(f.plan.id, 'src/a.js', 2, 'worker-b'));
  assert.notEqual(grant.token, f.oldToken);

  // The old owner/token is invalid on the latest authoritative state, also with its old epoch.
  assert.equal(hasWriteAuthority(issued.ownership, { owner: 'worker-a', resource: 'src/a.js', token: f.oldToken }), false);
  assert.equal(hasWriteAuthority(issued.ownership, { owner: 'worker-a', resource: 'src/a.js', token: f.oldToken, epoch: 1 }), false);
  assert.throws(() => assertWriteAuthority(issued.ownership, { owner: 'worker-a', resource: 'src/a.js', token: f.oldToken }), codeOf('ownership/stale-token'));
  // The new owner works with the new token, and the old worker's handoff is recorded as invalidated.
  assert.equal(assertWriteAuthority(issued.ownership, { owner: 'worker-b', resource: 'src/a.js', token: grant.token, epoch: 2 }), true);
  assert.deepEqual(issued.handoff.invalidated, [{ resource: 'src/a.js', owner: 'worker-a', epoch: 1, token: f.oldToken }]);
  // The old worker cannot hand off (or write) again from the latest state.
  assert.throws(() => issueHandoff(handoffInput({ ...f, ownership: issued.ownership })), codeOf('ownership/not-owner'));

  // A second handoff advances the epoch again and invalidates worker-b's token.
  const next = issueHandoff({ ...handoffInput(f, { ownership: issued.ownership, from: 'worker-b', to: 'worker-c', at: AT }), goalRevision: issued.handoff.goalRevision });
  assert.equal(next.ownership.epoch, 3);
  assert.equal(hasWriteAuthority(next.ownership, { owner: 'worker-b', resource: 'src/a.js', token: grant.token }), false);
  assert.equal(hasWriteAuthority(next.ownership, { owner: 'worker-c', resource: 'src/a.js', token: next.handoff.resourceOwnership[0].token }), true);

  // Direct transfer guards + deterministic token.
  assert.equal(ownershipToken('p', 'src/a.js', 2, 'w'), ownershipToken('p', './src/a.js', 2, 'w'));
  assert.throws(() => transferOwnership(f.ownership, { from: 'worker-b', to: 'worker-c', resources: ['src/a.js'] }), codeOf('ownership/not-owner'));
  assert.throws(() => transferOwnership(f.ownership, { from: 'worker-a', to: 'worker-a', resources: ['src/a.js'] }), codeOf('ownership/same-owner'));
  assert.throws(() => transferOwnership(f.ownership, { from: 'worker-a', to: 'worker-b', resources: ['src/none.js'] }), codeOf('ownership/not-owner'));

  // Revocation also invalidates the token.
  const revoked = revokeOwnership(f.ownership, { resources: ['src/a.js'], at: AT });
  assert.equal(revoked.state.epoch, 2);
  assert.equal(hasWriteAuthority(revoked.state, { owner: 'worker-a', resource: 'src/a.js', token: f.oldToken }), false);
  assert.equal(revoked.revoked.length, 1);
});

test('handoff object validates goal+revision, base commit, changed files, decisions, evidence, questions, ownership and exact next step', () => {
  const f = handoffFixture();
  const issued = issueHandoff(handoffInput(f));
  const { handoff, ownership } = issued;
  assert.equal(handoff.schema, 'shall.autoteam.handoff.v1');
  assert.equal(handoff.planId, f.plan.id);
  assert.equal(handoff.taskId, 't1');
  assert.equal(handoff.from, 'worker-a');
  assert.equal(handoff.to, 'worker-b');
  assert.equal(handoff.goal, f.plan.goal);
  assert.equal(handoff.goalRevision, f.plan.revision);
  assert.equal(handoff.baseCommit, '4e47830abcdef1234567890');
  assert.deepEqual(handoff.changedFiles, ['src/a.js']);
  assert.equal(handoff.acceptedDecisions[0].id, 'd1');
  assert.equal(handoff.evidence.length, 1);
  assert.equal(handoff.outstandingQuestions.length, 1);
  assert.equal(handoff.nextStep, handoffInput(f).nextStep);
  assert.equal(handoff.resourceOwnership.length, 1);
  assert.equal(validateHandoff(handoff, { plan: f.plan }).ok, true);
  assert.equal(validateHandoff(handoff).ok, true);
  assert.equal(assertValidHandoff(handoff, { plan: f.plan }), handoff);

  // Every required field is genuinely required.
  for (const field of HANDOFF_REQUIRED_FIELDS) {
    const broken = clone(handoff);
    delete broken[field];
    const validation = validateHandoff(broken);
    assert.equal(validation.ok, false, `deleting ${field} must invalidate the handoff`);
    assert.ok(validation.errors.some((e) => e.path === field || String(e.path).startsWith(field)), `error should mention ${field}`);
  }
  const noSteps = clone(handoff);
  noSteps.nextStep = '   ';
  assert.equal(validateHandoff(noSteps).ok, false);

  // Goal/revision must match the plan authoritatively.
  assert.throws(() => issueHandoff(handoffInput(f, { goal: 'Different goal' })), codeOf('handoff/goal-mismatch'));
  assert.throws(() => issueHandoff(handoffInput(f, { goalRevision: f.plan.revision + 1 })), codeOf('handoff/revision-mismatch'));
  const wrongRev = clone(handoff);
  wrongRev.goalRevision += 1;
  assert.equal(validateHandoff(wrongRev, { plan: f.plan }).ok, false);
  const wrongGoal = clone(handoff);
  wrongGoal.goal = 'Different goal';
  assert.equal(validateHandoff(wrongGoal, { plan: f.plan }).ok, false);

  // Missing/malformed context is refused at issue time.
  assert.throws(() => issueHandoff(handoffInput(f, { baseCommit: '' })), codeOf('handoff/base-commit-required'));
  assert.throws(() => issueHandoff(handoffInput(f, { evidence: [] })), codeOf('handoff/evidence-required'));
  assert.throws(() => issueHandoff(handoffInput(f, { nextStep: '' })), codeOf('handoff/next-step-required'));
  assert.throws(() => issueHandoff(handoffInput(f, { changedFiles: ['src/outside.js'] })), codeOf('handoff/changed-file-outside-scope'));
  assert.throws(() => issueHandoff(handoffInput(f, { acceptedDecisions: 'not an array' })), codeOf('handoff/accepted-decisions-required'));
  assert.throws(() => issueHandoff(handoffInput(f, { taskId: 'missing' })), codeOf('handoff/task-not-found'));
  assert.throws(() => issueHandoff(handoffInput(f, { from: 'worker-a', to: 'worker-a' })), codeOf('handoff/same-worker'));
  assert.throws(() => issueHandoff(handoffInput(f, { ownership: createOwnershipState({ planId: 'another-plan' }) })), codeOf('ownership/plan-mismatch'));
  assert.throws(() => issueHandoff(handoffInput(f, { resources: ['src/a.test.js'] })), codeOf('ownership/not-owner'));
  // A draft plan cannot hand off.
  const draft = buildPlan([task('t1', { owner: 'worker-a' })], { planId: 'plan-draft' });
  const draftState = grantOwnership(createOwnershipState({ planId: draft.id }), { owner: 'worker-a', resources: ['src/t1.js'] }).state;
  assert.throws(() => issueHandoff({ plan: draft, taskId: 't1', from: 'worker-a', to: 'worker-b', ownership: draftState, baseCommit: 'abc', changedFiles: ['src/t1.js'], acceptedDecisions: [], evidence: ['x'], outstandingQuestions: [], nextStep: 'go' }), codeOf('handoff/plan-not-active'));

  // Tampered ownership token is rejected by validation.
  const tampered = clone(handoff);
  tampered.resourceOwnership[0].token = 'ot_tampered';
  assert.equal(validateHandoff(tampered).ok, false);
  // Test that standalone validation is not accidentally mutating the input.
  assert.equal(validateHandoff(handoff, { plan: f.plan }).ok, true);
  assert.equal(ownership.epoch, 2);
});

test('handoff excludes secrets and unnecessary context, and validates that the result is clean', () => {
  const f = handoffFixture();
  const secrets = {
    aws: 'AKIAIOSFODNN7EXAMPLE',
    bearer: 'test-only-token',
  };
  const issued = issueHandoff(handoffInput(f, {
    evidence: [
      { kind: 'log', text: `request failed: Authorization: Bearer ${secrets.bearer} for ${secrets.aws}` },
      { kind: 'config', apiKey: secrets.bearer, note: 'keep this decision' },
    ],
    acceptedDecisions: [{ id: 'd1', decision: 'retry once', password: 'hunter2' }],
    nextStep: 'Verify the result, do not log the api_key=letmein value',
    credentials: { aws: secrets.aws },
    rawTranscript: 'unrelated full transcript',
    permissions: { allowedTools: ['deploy'] },
    messages: ['unnecessary chat history'],
  }));
  const { handoff, ownership } = issued;
  const serialized = JSON.stringify(handoff);
  assert.ok(!serialized.includes(secrets.aws), 'AWS key must not survive');
  assert.ok(!serialized.includes(secrets.bearer), 'bearer token must not survive');
  assert.ok(!serialized.includes('hunter2'), 'password must not survive');
  assert.ok(!serialized.includes('letmein'), 'inline password must not survive');
  assert.equal(handoff.evidence[1].apiKey, '[REDACTED]');
  assert.equal(handoff.evidence[1].note, 'keep this decision');
  assert.equal(handoff.acceptedDecisions[0].password, '[REDACTED]');
  assert.equal(handoff.acceptedDecisions[0].decision, 'retry once');
  assert.match(handoff.nextStep, /\[REDACTED\]/);
  assert.ok(handoff.redactedFields.length > 0);
  // Excluded input context is not copied (names only are recorded).
  assert.equal(handoff.credentials, undefined);
  assert.equal(handoff.rawTranscript, undefined);
  assert.equal(handoff.permissions, undefined);
  assert.equal(handoff.messages, undefined);
  assert.deepEqual(handoff.omittedFields, ['credentials', 'messages', 'permissions', 'rawTranscript']);
  assert.ok(!('credentials' in handoff));
  assert.equal(ownership.epoch, 2);
  assert.equal(validateHandoff(handoff, { plan: f.plan }).ok, true, 'built handoff passes validation after redaction');

  // A handoff containing an unredacted secret is invalid.
  const dirty = clone(handoff);
  dirty.nextStep = `curl -H "Authorization: Bearer ${secrets.bearer}" https://example.invalid`;
  const validation = validateHandoff(dirty);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((e) => e.code === 'handoff/secret-detected'));
  assert.throws(() => assertValidHandoff(dirty), codeOf('handoff/secret-detected'));

  // Secret inside the plan goal is redacted too and still validates by goal digest.
  let goalPlan = buildPlan([task('t1', { owner: 'worker-a', allowedTools: ['read', 'edit'], allowedFiles: ['src/t1.js'], writeFiles: ['src/t1.js'], estimatedCost: 1 })], {
    planId: 'plan-secret-goal', goal: `Rotate the exposed ${secrets.aws} key safely`,
  });
  goalPlan = activatePlan(goalPlan, { actor: OWNER, at: AT });
  const goalState = grantOwnership(createOwnershipState({ planId: goalPlan.id }), { owner: 'worker-a', resources: ['src/t1.js'] }).state;
  const goalIssued = issueHandoff({
    plan: goalPlan, taskId: 't1', from: 'worker-a', to: 'worker-b', ownership: goalState,
    baseCommit: 'abc1234', changedFiles: ['src/t1.js'], acceptedDecisions: [], evidence: [{ kind: 'note', text: 'synthetic' }],
    outstandingQuestions: [], nextStep: 'Continue', at: AT,
  });
  assert.ok(!JSON.stringify(goalIssued.handoff).includes(secrets.aws));
  assert.match(goalIssued.handoff.goal, /\[REDACTED\]/);
  assert.equal(validateHandoff(goalIssued.handoff, { plan: goalPlan }).ok, true, 'goal digest validates a redacted goal');

  // redactSecrets is pure, idempotent and reports paths without values.
  const raw = { password: 'hunter2', nested: [{ text: `Bearer ${secrets.bearer}` }], keep: 1 };
  const once = redactSecrets(raw);
  const twice = redactSecrets(once.value);
  assert.deepEqual(twice.value, once.value);
  assert.deepEqual(twice.redactedFields, []);
  assert.ok(once.redactedFields.includes('$.password'));
  assert.equal(raw.password, 'hunter2', 'input not mutated');
  assert.deepEqual(findSecretPaths(raw).sort(), ['$.nested[0].text', '$.password'].sort());
  assert.ok(WRITE_TOOLS.includes('edit'));
});

// ---------------------------------------------------------------------------
// Independent review
// ---------------------------------------------------------------------------

const CHANGE = {
  id: 'change-1',
  revision: 1,
  title: 'Consequential change',
  author: 'worker-a',
  consequential: true,
  acceptanceCriteria: [
    { id: 'ac-1', statement: 'The named test passes' },
    { id: 'ac-2', statement: 'No file outside scope changed' },
  ],
};
const REPRO = { steps: ['npm test --workspace @shall/shall-product', 'observe the failing assertion'], expected: 'all tests pass', actual: '1 test fails' };
const REVIEWER = { id: 'reviewer-b', independent: true, available: true };

test('review: self-review is blocked at open, self-approval is rejected, and independence unavailable holds consequential work', () => {
  // Reviewer === author is rejected outright.
  assert.throws(() => openReview({ change: CHANGE, reviewer: 'worker-a', at: AT }), codeOf('review/self-review-blocked'));
  assert.throws(() => openReview({ change: CHANGE, reviewer: { id: 'worker-a', independent: true }, at: AT }), codeOf('review/self-review-blocked'));

  // A forged review that names the author as its reviewer still cannot self-approve.
  const opened = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT });
  const forged = clone(opened);
  forged.reviewer = 'worker-a';
  assert.throws(() => decideReview(forged, { decision: 'approve', reviewer: 'worker-a', at: AT }), codeOf('review/self-approval-forbidden'));

  // No independent reviewer available -> explicit hold, never silent approval.
  const noReviewer = openReview({ change: CHANGE, reviewer: null, at: AT });
  assert.equal(noReviewer.status, 'held');
  assert.equal(noReviewer.holdReason, 'independence_unavailable');
  const notIndependent = openReview({ change: CHANGE, reviewer: { id: 'reviewer-b', independent: false }, at: AT });
  assert.equal(notIndependent.status, 'held');
  assert.equal(notIndependent.holdReason, 'independence_unavailable');
  assert.throws(() => decideReview(notIndependent, { decision: 'approve', reviewer: 'reviewer-b', at: AT }), codeOf('review/independence-unavailable'));
  const unavailable = openReview({ change: CHANGE, reviewer: { id: 'reviewer-b', available: false }, at: AT });
  assert.equal(unavailable.status, 'held');
  assert.equal(unavailable.holdReason, 'reviewer_unavailable');
  assert.throws(() => decideReview(unavailable, { decision: 'approve', reviewer: 'reviewer-b', at: AT }), codeOf('review/held'));

  // Non-consequential work does not demand a declared-independent reviewer, but self-review is still blocked.
  const nonConsequential = openReview({ change: { ...CHANGE, consequential: false, privileged: false }, reviewer: { id: 'reviewer-b', independent: false }, at: AT });
  assert.equal(nonConsequential.independenceRequired, false);
  assert.equal(nonConsequential.status, 'in_review');
  assert.equal(decideReview(nonConsequential, { decision: 'approve', reviewer: 'reviewer-b', at: AT }).status, 'approved');
  assert.throws(() => openReview({ change: { ...CHANGE, consequential: false }, reviewer: 'worker-a', at: AT }), codeOf('review/self-review-blocked'));

  // Privileged operations always require independence even when not flagged consequential.
  const privileged = openReview({ change: { ...CHANGE, consequential: false, privileged: true }, reviewer: { id: 'reviewer-b', independent: false }, at: AT });
  assert.equal(privileged.independenceRequired, true);
  assert.equal(privileged.status, 'held');
  assert.equal(requiresIndependentReview({ consequential: true }), true);
  assert.equal(requiresIndependentReview({ consequential: false }), false);
  assert.equal(requiresIndependentReview({ consequential: false, privileged: true }), true);
});

test('review: reproducible findings bind to acceptance criteria, block approval until resolved, and only the assigned reviewer decides', () => {
  const opened = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT, reviewId: 'review-1' });
  assert.equal(opened.status, 'in_review');
  assert.equal(opened.reviewer, 'reviewer-b');
  assert.equal(opened.author, 'worker-a');
  assert.equal(opened.independenceRequired, true);
  assert.deepEqual(opened.acceptanceCriteria.map((c) => c.id), ['ac-1', 'ac-2']);
  assert.deepEqual(openReview({ change: CHANGE, reviewer: REVIEWER, at: AT, reviewId: 'review-1' }), opened, 'deterministic');

  assert.throws(() => addFinding(opened, { criterionId: 'unknown', summary: 'x', reproduction: REPRO }, { at: AT }), codeOf('review/unknown-criterion'));
  assert.throws(() => addFinding(opened, { criterionId: 'ac-1', summary: 'x', reproduction: { ...REPRO, steps: [] } }, { at: AT }), codeOf('review/reproduction-required'));
  assert.throws(() => addFinding(opened, { criterionId: 'ac-1', summary: 'x', reproduction: { ...REPRO, expected: '' } }, { at: AT }), codeOf('review/reproduction-required'));
  assert.throws(() => addFinding(opened, { criterionId: 'ac-1', summary: 'x', reproduction: { ...REPRO, actual: '' } }, { at: AT }), codeOf('review/reproduction-required'));
  assert.throws(() => addFinding(opened, { criterionId: 'ac-1', summary: '', reproduction: REPRO }, { at: AT }), codeOf('review/finding-summary-required'));

  const withFinding = addFinding(opened, { criterionId: 'ac-1', summary: 'The suite fails on the new assertion', reproduction: REPRO }, { at: AT });
  assert.equal(withFinding.findings.length, 1);
  const finding = withFinding.findings[0];
  assert.equal(finding.criterionId, 'ac-1');
  assert.equal(finding.criterionStatement, 'The named test passes');
  assert.equal(finding.status, 'open');
  assert.deepEqual(finding.reproduction, REPRO);
  assert.equal(withFinding.findings.length, 1, 'input review not mutated');
  assert.equal(opened.findings.length, 0);

  // only the assigned reviewer may decide; approval with an open finding is refused
  assert.throws(() => decideReview(withFinding, { decision: 'approve', reviewer: 'someone-else', at: AT }), codeOf('review/not-assigned-reviewer'));
  assert.throws(() => decideReview(withFinding, { decision: 'approve', reviewer: 'reviewer-b', at: AT }), codeOf('review/open-findings'));
  assert.throws(() => decideReview(withFinding, { decision: 'maybe', reviewer: 'reviewer-b', at: AT }), codeOf('review/invalid-decision'));

  // Resolving needs evidence; approval is still impossible from changes_requested until resubmission.
  assert.throws(() => resolveFinding(withFinding, finding.id, { evidence: [], at: AT }), codeOf('review/resolution-evidence-required'));
  assert.throws(() => resolveFinding(withFinding, 'no-such-finding', { evidence: 'n/a', at: AT }), codeOf('review/finding-not-found'));
  const resolved = resolveFinding(withFinding, finding.id, { evidence: 'npm test now passes 12/12', at: AT });
  assert.equal(resolved.findings[0].status, 'resolved');
  assert.deepEqual(resolved.findings[0].resolution, { evidence: 'npm test now passes 12/12', resolvedAt: AT });
  const approved = decideReview(resolved, { decision: 'approve', reviewer: 'reviewer-b', at: AT });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.approvedBy, 'reviewer-b');
  assert.equal(approved.approvedAt, AT);
  assert.equal(approved.decisions.at(-1).decision, 'approve');
  assert.throws(() => decideReview(approved, { decision: 'approve', reviewer: 'reviewer-b', at: AT }), codeOf('review/not-in-review'));
  assert.throws(() => resolveFinding(approved, finding.id, { evidence: 'again' }), codeOf('review/invalid-state'));
});

test('review: repair cycles are bounded; exhausting them holds the review instead of looping forever', () => {
  let review = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT, reviewId: 'review-cap', maxRepairCycles: 2 });
  assert.equal(review.repairCycles, 0);
  assert.equal(review.maxRepairCycles, 2);

  review = addFinding(review, { criterionId: 'ac-1', summary: 'First failing criterion', reproduction: REPRO }, { at: AT });
  const f1 = review.findings[0].id;
  review = decideReview(review, { decision: 'request_changes', reviewer: 'reviewer-b', at: AT, rationale: 'please repair' });
  assert.equal(review.status, 'changes_requested');
  assert.equal(review.repairCycles, 1);
  assert.throws(() => resubmitReview(review, { at: AT }), codeOf('review/open-findings'), 'cannot resubmit with unresolved findings');
  assert.throws(() => decideReview(review, { decision: 'approve', reviewer: 'reviewer-b', at: AT }), codeOf('review/not-in-review'));
  review = resolveFinding(review, f1, { evidence: 'repair commit a1 + passing test', at: AT });
  review = resubmitReview(review, { at: AT });
  assert.equal(review.status, 'in_review');
  assert.equal(review.changeRevision, 2);
  assert.equal(review.repairCycles, 1);

  review = addFinding(review, { criterionId: 'ac-2', summary: 'Second round fails regression check', reproduction: { ...REPRO, actual: 'scope check fails' } }, { at: AT });
  const f2 = review.findings.at(-1).id;
  review = decideReview(review, { decision: 'request_changes', reviewer: 'reviewer-b', at: AT });
  assert.equal(review.status, 'changes_requested');
  assert.equal(review.repairCycles, 2);
  review = resolveFinding(review, f2, { evidence: 'scope restored', at: AT });
  review = resubmitReview(review, { at: AT });
  assert.equal(review.changeRevision, 3);

  review = addFinding(review, { criterionId: 'ac-1', summary: 'Third round still fails the same criterion', reproduction: REPRO }, { at: AT });
  const capped = decideReview(review, { decision: 'request_changes', reviewer: 'reviewer-b', at: AT });
  assert.equal(capped.status, 'held');
  assert.equal(capped.holdReason, 'repair_cycle_limit');
  assert.equal(capped.repairCycles, 2, 'no third repair cycle is granted');
  assert.equal(capped.decisions.at(-1).outcome, 'held');
  assert.throws(() => decideReview(capped, { decision: 'approve', reviewer: 'reviewer-b', at: AT }), codeOf('review/held'));
  assert.throws(() => decideReview(capped, { decision: 'request_changes', reviewer: 'reviewer-b', at: AT }), codeOf('review/held'));
  assert.throws(() => resubmitReview(capped, { at: AT }), codeOf('review/invalid-state'));

  // A zero repair budget holds on the very first request for changes.
  let zero = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT, maxRepairCycles: 0 });
  zero = addFinding(zero, { criterionId: 'ac-1', summary: 'Fails immediately', reproduction: REPRO }, { at: AT });
  const heldAtZero = decideReview(zero, { decision: 'request_changes', reviewer: 'reviewer-b', at: AT });
  assert.equal(heldAtZero.status, 'held');
  assert.equal(heldAtZero.holdReason, 'repair_cycle_limit');
  assert.equal(heldAtZero.repairCycles, 0);

  // request_changes without a reproducible finding is refused; resubmission requires changes_requested.
  let empty = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT });
  assert.throws(() => decideReview(empty, { decision: 'request_changes', reviewer: 'reviewer-b', at: AT }), codeOf('review/no-open-findings'));
  assert.throws(() => resubmitReview(empty, { at: AT }), codeOf('review/invalid-state'));
  assert.throws(() => openReview({ change: { ...CHANGE, acceptanceCriteria: [] }, reviewer: REVIEWER, at: AT }), codeOf('review/acceptance-criteria-required'));
  assert.throws(() => openReview({ change: { ...CHANGE, acceptanceCriteria: ['ac-1', 'ac-1'] }, reviewer: REVIEWER, at: AT }), codeOf('review/duplicate-criterion'));
});

// ---------------------------------------------------------------------------
// Determinism / purity
// ---------------------------------------------------------------------------

test('pure deterministic core: repeated calls are deep-equal and inputs stay untouched', () => {
  const inputTasks = [task('d1'), task('d2', { dependsOn: ['d1'] })];
  const inputSnapshot = JSON.stringify(inputTasks);
  const a = buildPlan(inputTasks);
  const b = buildPlan(clone(inputTasks));
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(inputTasks), inputSnapshot, 'buildTeamPlan must not mutate input tasks');

  const before = JSON.stringify(a);
  const assigned = assignPlan(a, { agents: AGENTS, at: AT });
  const active = activatePlan(assigned.plan, { actor: OWNER, at: AT });
  schedulePlan(active);
  assert.equal(JSON.stringify(a), before, 'transitions must not mutate the source plan');

  // Deterministic ids without randomness or wall-clock time.
  assert.equal(a.id, 'plan-1');
  assert.equal(assigned.plan.tasks[0].owner, assigned.plan.tasks[1].owner);
  const r1 = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT });
  const r2 = openReview({ change: CHANGE, reviewer: REVIEWER, at: AT });
  assert.equal(r1.id, r2.id);
  assert.deepEqual(r1, r2);
  assert.equal(createOwnershipState({ planId: 'p' }).epoch, 0);
  assert.equal(ownershipToken('p', 'src/x.js', 1, 'w'), ownershipToken('p', 'src/x.js', 1, 'w'));
  // Everything round-trips through JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(active)), active);
  assert.deepEqual(JSON.parse(JSON.stringify(r1)), r1);
  assert.ok(Object.isFrozen(AUTO_TEAM_ROLES));
  assert.ok(Object.isFrozen(DEFAULT_TEAM_ENVELOPE));
  // Normalised path claims and compact error summaries.
  assert.equal(normalizeClaimPath('./src/a.js'), 'src/a.js');
  assert.equal(normalizeClaimPath('src\\a.js'), 'src/a.js');
  assert.equal(normalizeClaimPath('  '), null);
  assert.equal(summarizeErrors([{ code: 'plan/x', message: 'bad' }]), 'plan/x: bad');
});

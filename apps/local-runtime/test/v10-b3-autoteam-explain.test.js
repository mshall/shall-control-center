// B3-SLICE — owner-only read-only Auto Team plan/eligibility explanation.
//
// Synthetic fixtures only: temp SQLite files under tmpdir (normal migrations),
// a loopback test IdP for the auth case and fixed clocks. No real provider,
// model, agent, credential, Keychain, live data, network, deploy or dispatch
// is touched. Every explain request is a stateless planning preview: no plan,
// ownership, review, handoff or history row is created.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  AUTO_TEAM_EXPLANATION_SCHEMA, AUTO_TEAM_EXPLAIN_PATH, AUTO_TEAM_EXPLAIN_QUERY_FIELDS,
  AUTO_TEAM_EXPLAIN_LIMITS, AutoTeamExplainError,
  parseAutoTeamExplainQuery, explainAutoTeam, explainAutoTeamFromUrl,
} from '../src/autoTeamExplain.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = Date.parse('2026-12-25T10:00:00.000Z');
const SENTINEL = 'w732-synthetic-private-sentinel';
const LIMITS = AUTO_TEAM_EXPLAIN_LIMITS;

const ENVELOPE = Object.freeze({
  maxParallel: 3,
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
    deliverable: `Deliverable for ${id}`,
    allowedFiles: [`src/${id}.js`],
    writeFiles: [`src/${id}.js`],
    allowedTools: ['read', 'edit', 'test'],
    estimatedCost: 1,
    deadline: '2026-12-31',
    test: `test/${id}.test.js`,
    stopCondition: 'the named test passes and no file outside the scope changed',
    ...overrides,
  };
}

const AGENTS = Object.freeze([
  { id: 'claude-dev', provider: 'claude', capabilities: ['implementation', 'testing', 'research'] },
  { id: 'deepseek-dev', provider: 'DeepSeek', capabilities: ['implementation', 'testing'] },
]);

function baseRequirements(overrides = {}) {
  return {
    workspaceId: 'ws-b3-explain',
    goal: 'Explain a synthetic Auto Team plan',
    template: 'manual',
    roles: ['planner', 'implementer', 'researcher', 'qa', 'reviewer'],
    envelope: ENVELOPE,
    tasks: [task('t1'), task('t2')],
    agents: AGENTS,
    ...overrides,
  };
}

function queryFor(requirements) {
  return new URLSearchParams({ requirements: JSON.stringify(requirements) }).toString();
}

function expectExplainError(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error?.name, 'AutoTeamExplainError');
    assert.ok(error instanceof AutoTeamExplainError);
    assert.equal(error.code, code);
    assert.equal(error.status, 400);
    assert.ok(error.message.startsWith(code));
    return true;
  });
}

function allFrozen(value) {
  if (!value || typeof value !== 'object') return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(allFrozen);
}

// ---------------------------------------------------------------------------
// 1. Strict bounded query parsing
// ---------------------------------------------------------------------------

test('B3 explain query: only one bounded requirements JSON parameter is accepted; errors are fixed and never echo input', () => {
  assert.deepEqual([...AUTO_TEAM_EXPLAIN_QUERY_FIELDS], ['requirements']);
  assert.equal(AUTO_TEAM_EXPLAIN_LIMITS.maxQueryLength, 32_768);
  assert.equal(AUTO_TEAM_EXPLAIN_LIMITS.maxTasks, 16);
  assert.equal(AUTO_TEAM_EXPLAIN_LIMITS.maxAgents, 16);
  assert.equal(AUTO_TEAM_EXPLAIN_LIMITS.maxReviewers, 8);

  const requirements = baseRequirements();
  const parsed = parseAutoTeamExplainQuery(`?${queryFor(requirements)}`);
  assert.deepEqual(parsed.requirements, requirements);
  assert.deepEqual(parseAutoTeamExplainQuery(new URLSearchParams(queryFor(requirements))).requirements, requirements);

  expectExplainError(() => parseAutoTeamExplainQuery(''), 'auto_team_explain/missing_requirements');
  expectExplainError(() => parseAutoTeamExplainQuery(new URLSearchParams()), 'auto_team_explain/missing_requirements');

  const unknown = parseAutoTeamExplainQueryTry(`?ownerId=${SENTINEL}`);
  assert.equal(unknown.error.code, 'auto_team_explain/unknown_query_field');
  assert.equal(unknown.error.message.includes(SENTINEL), false);

  const duplicate = parseAutoTeamExplainQueryTry(
    `?requirements=${encodeURIComponent('{}')}&requirements=${encodeURIComponent('{}')}`);
  assert.equal(duplicate.error.code, 'auto_team_explain/duplicate_query_field');

  const invalidJson = parseAutoTeamExplainQueryTry(`?requirements=${encodeURIComponent(`{"goal":"${SENTINEL}`)}`);
  assert.equal(invalidJson.error.code, 'auto_team_explain/invalid_json');
  assert.equal(invalidJson.error.message.includes(SENTINEL), false);

  const tooLong = parseAutoTeamExplainQueryTry(`?requirements=${'x'.repeat(LIMITS.maxJsonFieldLength + 1)}`);
  assert.equal(tooLong.error.code, 'auto_team_explain/value_too_long');

  const tooManyPairs = parseAutoTeamExplainQueryTry(
    Array.from({ length: LIMITS.maxQueryPairs + 1 }, () => `requirements=${encodeURIComponent('{}')}`).join('&'));
  assert.equal(tooManyPairs.error.code, 'auto_team_explain/query_too_large');

  const hugeQuery = parseAutoTeamExplainQueryTry(`?requirements=${'a'.repeat(LIMITS.maxQueryLength + 1)}`);
  assert.equal(hugeQuery.error.code, 'auto_team_explain/query_too_large');

  const tooDeep = parseAutoTeamExplainQueryTry(
    `?requirements=${encodeURIComponent(`${'['.repeat(LIMITS.maxJsonDepth + 1)}${']'.repeat(LIMITS.maxJsonDepth + 1)}`)}`);
  assert.equal(tooDeep.error.code, 'auto_team_explain/json_too_deep');

  const manyNodes = '[' + Array.from({ length: LIMITS.maxJsonNodes + 1 }, () => '[]').join(',') + ']';
  // Raw brackets keep the query under the transport length while the decoded
  // JSON still exceeds the node bound (URLSearchParams decodes them).
  const tooManyNodes = parseAutoTeamExplainQueryTry(`?requirements=${manyNodes}`);
  assert.equal(tooManyNodes.error.code, 'auto_team_explain/json_too_large');

  // The URL wrapper rejects non-URL input with a fixed error too.
  expectExplainError(() => explainAutoTeamFromUrl('not a url'), 'auto_team_explain/invalid_url');
});

function parseAutoTeamExplainQueryTry(query) {
  try {
    parseAutoTeamExplainQuery(query);
  } catch (error) {
    return { error };
  }
  assert.fail('expected parseAutoTeamExplainQuery to reject');
}

// ---------------------------------------------------------------------------
// 2. Strict requirements shape / type / bound validation
// ---------------------------------------------------------------------------

test('B3 explain validation: unknown fields, wrong types and out-of-bound values are rejected with fixed 400 errors (no raw echo)', () => {
  expectExplainError(() => explainAutoTeam([]), 'auto_team_explain/invalid_requirements');
  expectExplainError(() => explainAutoTeam(null), 'auto_team_explain/invalid_requirements');
  expectExplainError(() => explainAutoTeam(baseRequirements({ extra: SENTINEL })), 'auto_team_explain/unknown_field');
  expectExplainError(() => explainAutoTeam(baseRequirements({ workspaceId: '   ' })), 'auto_team_explain/invalid_text');
  expectExplainError(() => explainAutoTeam(baseRequirements({ goal: 'g'.repeat(LIMITS.maxTextLength + 1) })),
    'auto_team_explain/value_too_long');
  expectExplainError(() => explainAutoTeam(baseRequirements({ template: 'hybrid' })), 'auto_team_explain/invalid_template');
  expectExplainError(() => explainAutoTeam(baseRequirements({ roles: ['planner', 'wizard'] })), 'auto_team_explain/invalid_role');
  expectExplainError(() => explainAutoTeam(baseRequirements({ roles: ['planner', 'planner'] })), 'auto_team_explain/duplicate_role');
  expectExplainError(() => explainAutoTeam(baseRequirements({ roles: [] })), 'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({ complexity: 'epic' })), 'auto_team_explain/invalid_complexity');

  // envelope bounds
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, extra: 1 } })),
    'auto_team_explain/unknown_field');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: 'big' })), 'auto_team_explain/invalid_envelope');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxParallel: 0 } })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxParallel: 17 } })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxParallelPerRole: { implementer: 0 } } })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxParallelPerRole: { wizard: 1 } } })),
    'auto_team_explain/invalid_envelope');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxPending: 1 } })),
    'auto_team_explain/unknown_field');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxDelegationDepth: 5 } })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxRepairCycles: 9 } })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ envelope: { ...ENVELOPE, maxEstimatedCost: -1 } })),
    'auto_team_explain/out_of_bounds');

  // tasks
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [] })), 'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({
    tasks: Array.from({ length: LIMITS.maxTasks + 1 }, (_, index) => task(`t${index}`)),
  })), 'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { extra: SENTINEL })] })),
    'auto_team_explain/unknown_field');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { deliverable: '' })] })),
    'auto_team_explain/invalid_text');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { deliverable: 'd'.repeat(LIMITS.maxTextLength + 1) })] })),
    'auto_team_explain/value_too_long');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { role: 'wizard' })] })),
    'auto_team_explain/invalid_role');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { allowedFiles: 'src' })] })),
    'auto_team_explain/invalid_list');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { allowedTools: undefined })] })),
    'auto_team_explain/invalid_list');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { estimatedCost: -1 })] })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { estimatedCost: '1' })] })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { deadline: '' })] })),
    'auto_team_explain/invalid_text');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { deadline: null })] })),
    'auto_team_explain/invalid_deadline');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { consequential: 'yes' })] })),
    'auto_team_explain/invalid_boolean');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { delegationDepth: 5 })] })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { dependsOn: Array.from({ length: LIMITS.maxDependsOn + 1 }, (_, i) => `d${i}`) })] })),
    'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { requiredCapabilities: 'implementation' })] })),
    'auto_team_explain/invalid_list');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1'), task('t1')] })),
    'auto_team_explain/duplicate_id');
  expectExplainError(() => explainAutoTeam(baseRequirements({ tasks: [task('t1', { owner: 'asserted-owner' })] })),
    'auto_team_explain/unknown_field');

  // agents
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [] })), 'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({
    agents: Array.from({ length: LIMITS.maxAgents + 1 }, (_, index) => ({ id: `a${index}`, capabilities: ['implementation'] })),
  })), 'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], extra: 1 }] })),
    'auto_team_explain/unknown_field');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1' }] })), 'auto_team_explain/invalid_list');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], roles: ['wizard'] }] })),
    'auto_team_explain/invalid_role');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], roles: 'implementer' }] })),
    'auto_team_explain/invalid_list');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], available: 'no' }] })),
    'auto_team_explain/invalid_boolean');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], enabled: 'yes' }] })),
    'auto_team_explain/invalid_boolean');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], costLimit: -1 }] })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({ agents: [{ id: 'a1', capabilities: ['implementation'], maxDelegationDepth: 5 }] })),
    'auto_team_explain/out_of_bounds');
  expectExplainError(() => explainAutoTeam(baseRequirements({
    agents: [{ id: 'a1', capabilities: ['implementation'] }, { id: 'a1', capabilities: ['implementation'] }],
  })), 'auto_team_explain/duplicate_id');

  // reviewers
  expectExplainError(() => explainAutoTeam(baseRequirements({
    reviewers: Array.from({ length: LIMITS.maxReviewers + 1 }, (_, index) => ({ id: `r${index}` })),
  })), 'auto_team_explain/list_size');
  expectExplainError(() => explainAutoTeam(baseRequirements({ reviewers: [{ independent: true }] })),
    'auto_team_explain/invalid_text');
  expectExplainError(() => explainAutoTeam(baseRequirements({ reviewers: [{ id: 'r1', independent: 'yes' }] })),
    'auto_team_explain/invalid_boolean');
  expectExplainError(() => explainAutoTeam(baseRequirements({ reviewers: [{ id: 'r1', extra: 1 }] })),
    'auto_team_explain/unknown_field');
  expectExplainError(() => explainAutoTeam(baseRequirements({ reviewers: [{ id: 'r1' }, { id: 'r1' }] })),
    'auto_team_explain/duplicate_id');
});

// ---------------------------------------------------------------------------
// 3. Pure Auto Team rejections map to fixed 400 codes (no messages/ids echoed)
// ---------------------------------------------------------------------------

test('B3 explain pure-core rejections: cycle, role, tool-envelope, write-scope and cost errors are 400 with fixed codes/paths only', () => {
  const cyclicIds = [`${SENTINEL}-a`, `${SENTINEL}-b`];
  const cyclic = baseRequirements({
    tasks: [
      task(cyclicIds[0], { dependsOn: [cyclicIds[1]] }),
      task(cyclicIds[1], { dependsOn: [cyclicIds[0]] }),
    ],
  });
  try {
    explainAutoTeam(cyclic);
    assert.fail('expected cycle rejection');
  } catch (error) {
    assert.equal(error.name, 'AutoTeamExplainError');
    assert.equal(error.code, 'dependency/cycle');
    assert.equal(error.status, 400);
    assert.ok(error.reasons.some((reason) => reason.code === 'dependency/cycle'));
    assert.equal(error.message.includes(SENTINEL), false);
    assert.equal(JSON.stringify({ error: error.message, code: error.code, reasons: error.reasons }).includes(SENTINEL), false);
  }

  expectExplainError(() => explainAutoTeam(baseRequirements({
    roles: ['implementer', 'reviewer'],
    tasks: [task('t1', { role: 'qa' })],
  })), 'plan/role-not-in-template');

  expectExplainError(() => explainAutoTeam(baseRequirements({
    envelope: { ...ENVELOPE, allowedTools: ['read'] },
  })), 'plan/tool-not-allowed');

  expectExplainError(() => explainAutoTeam(baseRequirements({
    tasks: [task('t1', { allowedFiles: ['src/a.js'], writeFiles: ['src/b.js'] })],
  })), 'plan/write-outside-allowed-files');

  expectExplainError(() => explainAutoTeam(baseRequirements({
    envelope: { ...ENVELOPE, maxEstimatedCost: 1 },
    tasks: [task('t1', { estimatedCost: 5 })],
  })), 'plan/cost-exceeds-envelope');

  expectExplainError(() => explainAutoTeam(baseRequirements({
    template: 'automatic',
    tasks: [task('t1', { role: 'qa', dependsOn: ['missing-task'] })],
  })), 'dependency/unknown-dependency');

  // A rejection reason carries a fixed index-based path only, never text or ids.
  try {
    explainAutoTeam(baseRequirements({
      envelope: { ...ENVELOPE, allowedTools: ['read'] },
      tasks: [task(SENTINEL, { allowedTools: ['edit'] })],
    }));
    assert.fail('expected tool rejection');
  } catch (error) {
    assert.equal(error.code, 'plan/tool-not-allowed');
    assert.equal(JSON.stringify(error.reasons).includes(SENTINEL), false);
    assert.ok(error.reasons.every((reason) => reason.path === undefined || /^[A-Za-z0-9_.[\]$]{1,80}$/.test(reason.path)));
  }
});

// ---------------------------------------------------------------------------
// 4. Deterministic plan, assignment, waves and exclusive write claims
// ---------------------------------------------------------------------------

test('B3 explain plan/waves: deterministic draft plan, DeepSeek implementer preference, dependencies, exclusive write claims and caps', () => {
  const requirements = baseRequirements({
    tasks: [
      task('t1', { allowedFiles: ['src/shared.js'], writeFiles: ['src/shared.js'], allowedTools: ['read', 'edit'] }),
      task('t2', { allowedFiles: ['src/shared.js'], writeFiles: ['src/shared.js'], allowedTools: ['read', 'edit'] }),
      task('t3', { allowedFiles: ['src/other.js'], writeFiles: ['src/other.js'], allowedTools: ['read', 'edit'] }),
      task('t4', { dependsOn: ['t3'], allowedFiles: ['src/dependent.js'], writeFiles: ['src/dependent.js'], allowedTools: ['read', 'edit'] }),
      task('q1', {
        role: 'qa', allowedFiles: ['qa'], writeFiles: ['qa/result.json'], allowedTools: ['read', 'test'], estimatedCost: 1,
      }),
    ],
  });
  const before = JSON.stringify(requirements);
  const first = explainAutoTeam(requirements);
  const second = explainAutoTeam(JSON.parse(before));

  assert.equal(JSON.stringify(first), JSON.stringify(second), 'identical requirements give byte-identical JSON');
  assert.equal(JSON.stringify(requirements), before, 'caller requirements are never mutated');
  assert.equal(allFrozen(first), true, 'the whole explanation is deep-frozen');
  assert.equal(AUTO_TEAM_EXPLANATION_SCHEMA, first.schema);
  assert.equal(first.observationSource, 'owner_supplied_query');
  assert.equal(first.readOnly, true);
  assert.equal(first.advisoryOnly, true);
  assert.equal(first.persisted, false);
  assert.equal(first.dispatchPerformed, false);
  assert.equal(first.executionAuthorized, false);
  assert.equal(first.gates.advisoryOnly, true);

  // Draft plan normalization (buildTeamPlan) — nothing activated or persisted.
  assert.match(first.plan.id, /^plan_[0-9a-f]{12}$/);
  assert.equal(first.plan.schema, 'shall.autoteam.plan.v1');
  assert.equal(first.plan.status, 'draft');
  assert.equal(first.plan.revision, 2);
  assert.equal(first.plan.workspaceId, 'ws-b3-explain');
  assert.deepEqual(first.plan.template, { mode: 'manual', roles: ['planner', 'implementer', 'researcher', 'qa', 'reviewer'] });
  assert.equal(first.plan.tasks.length, 5);
  assert.equal(first.plan.tasks[0].owner, 'deepseek-dev');
  assert.ok(first.plan.tasks.every((entry) => entry.owner !== null));

  // Capability assignment: DeepSeek preferred for implementer (even listed second);
  // QA goes to the agent with the stronger capability set.
  assert.equal(first.assignment.assignments.find((entry) => entry.taskId === 't1').agentId, 'deepseek-dev');
  assert.equal(first.assignment.assignments.find((entry) => entry.taskId === 't3').agentId, 'deepseek-dev');
  assert.equal(first.assignment.assignments.find((entry) => entry.taskId === 'q1').agentId, 'claude-dev');
  assert.equal(first.assignment.unassigned.length, 0);
  assert.equal(first.counts.assigned, 5);
  assert.equal(first.gates.activationReady, true);

  // t1/t2 claim the same write path, t3 is disjoint: t2 defers in wave 0 and
  // shares one wave only after t1 released the claim. t4 waits for dependency t3.
  assert.deepEqual(first.waves.map((wave) => wave.tasks), [['t1', 't3', 'q1'], ['t2', 't4']]);
  assert.deepEqual(first.order, first.waves.flatMap((wave) => wave.tasks));
  const shared = first.deferred.find((entry) => entry.taskId === 't2' && entry.reason === 'shared_write');
  assert.ok(shared);
  assert.deepEqual(shared.blockedBy, ['t1']);
  assert.deepEqual(shared.paths, ['src/shared.js']);
  assert.equal(shared.wave, 0);
  for (const wave of first.waves) {
    const claimed = wave.claims.flatMap((claim) => claim.paths);
    assert.equal(new Set(claimed).size, claimed.length, `wave ${wave.index} must not double-claim a path`);
  }
  assert.deepEqual(first.waves[0].claims.find((claim) => claim.taskId === 't1'),
    { taskId: 't1', paths: ['src/shared.js'] });
  assert.equal(first.deferred.some((entry) => entry.taskId === 't4' && entry.reason === 'shared_write'), false);

  // The pure core is the single source of truth: same plan via schedulePlan.
  assert.deepEqual(first.scheduling, { maxParallel: 3, configuredMaxParallel: 3, simple: false });
  assert.equal(first.counts.tasks, 5);
  assert.equal(first.counts.waves, 2);

  // 'simple' complexity serializes everything into one call at a time.
  const simple = explainAutoTeam(baseRequirements({
    complexity: 'simple',
    tasks: [task('s1'), task('s2', { allowedFiles: ['src/s2.js'], writeFiles: ['src/s2.js'] })],
  }));
  assert.equal(simple.scheduling.simple, true);
  assert.equal(simple.scheduling.maxParallel, 1);
  assert.equal(simple.scheduling.configuredMaxParallel, 3);
  assert.deepEqual(simple.waves.map((wave) => wave.tasks), [['s1'], ['s2']]);

  // Per-role caps flow through the pure scheduler untouched.
  const roleCapped = explainAutoTeam(baseRequirements({
    envelope: { ...ENVELOPE, maxParallelPerRole: { implementer: 1 } },
    tasks: [task('i1'), task('i2')],
  }));
  assert.deepEqual(roleCapped.waves.map((wave) => wave.tasks), [['i1'], ['i2']]);
  assert.ok(roleCapped.deferred.some((entry) => entry.taskId === 'i2' && entry.reason === 'role_cap'));
});

// ---------------------------------------------------------------------------
// 5. Eligibility: per-task agent eligibility and exclusion reasons
// ---------------------------------------------------------------------------

test('B3 explain eligibility: unavailable, capability, role, tool, cost and delegation exclusions mirror assignPlan; unassigned tasks block activation', () => {
  const requirements = baseRequirements({
    envelope: { ...ENVELOPE, maxEstimatedCost: 30, maxDelegationDepth: 2 },
    tasks: [
      task('impl', { allowedTools: ['read', 'edit'], estimatedCost: 5 }),
      task('delegated', { allowedTools: ['read', 'edit'], estimatedCost: 1, delegationDepth: 1, allowedFiles: ['src/delegated.js'], writeFiles: ['src/delegated.js'] }),
      task('qa', { role: 'qa', allowedTools: ['read', 'test'], estimatedCost: 1, allowedFiles: ['qa'], writeFiles: ['qa/result.json'] }),
    ],
    agents: [
      { id: 'off', capabilities: ['implementation', 'testing'], available: false },
      { id: 'nocap', capabilities: [] },
      { id: 'role-only-impl', capabilities: ['implementation', 'testing'], roles: ['implementer'] },
      { id: 'tools-readonly', capabilities: ['implementation', 'testing'], tools: ['read'] },
      { id: 'cost-zero', capabilities: ['implementation', 'testing'], costLimit: 0 },
      { id: 'shallow', capabilities: ['implementation', 'testing'], maxDelegationDepth: 0 },
      { id: 'good', capabilities: ['implementation', 'testing'] },
    ],
  });
  const out = explainAutoTeam(requirements);
  const byTask = Object.fromEntries(out.eligibility.tasks.map((entry) => [entry.taskId, entry]));
  assert.deepEqual(byTask.impl.eligibleAgentIds, ['role-only-impl', 'shallow', 'good']);
  assert.deepEqual(byTask.delegated.eligibleAgentIds, ['role-only-impl', 'good']);
  assert.deepEqual(byTask.qa.eligibleAgentIds, ['shallow', 'good']);

  const codeFor = (taskId, agentId) => out.exclusions
    .find((entry) => entry.scope === 'assignment' && entry.taskId === taskId && entry.agentId === agentId)?.code;
  assert.equal(codeFor('impl', 'off'), 'agent_unavailable');
  assert.equal(codeFor('impl', 'nocap'), 'missing_capability');
  assert.equal(codeFor('impl', 'tools-readonly'), 'missing_tool');
  assert.equal(codeFor('impl', 'cost-zero'), 'cost_limit');
  assert.equal(codeFor('delegated', 'shallow'), 'delegation_depth');
  assert.equal(codeFor('qa', 'role-only-impl'), 'role_not_allowed');
  assert.equal(codeFor('impl', 'good'), undefined, 'an eligible agent is not an exclusion');
  for (const entry of out.eligibility.tasks) {
    const chosen = out.assignment.assignments.find((assignment) => assignment.taskId === entry.taskId)?.agentId;
    assert.ok(entry.eligibleAgentIds.includes(chosen), `${entry.taskId} owner must be one of its eligible agents`);
  }

  // All three tasks are still assigned to the same best eligible agent.
  assert.deepEqual(out.assignment.assignments.map((entry) => [entry.taskId, entry.agentId]),
    [['impl', 'good'], ['delegated', 'good'], ['qa', 'good']]);
  assert.equal(out.assignment.unassigned.length, 0);
  assert.equal(out.counts.assignmentExclusions, out.exclusions.filter((entry) => entry.scope === 'assignment').length);
  assert.equal(out.gates.activationReady, true);
  assert.deepEqual(out.gates.blockers, []);
  assert.deepEqual(out.reviewerIndependence.requiredTaskIds, []);

  // No eligible agent => explicit unassigned entry, task exclusion, and a
  // non-ready activation gate. The deterministic schedule still previews order.
  const unassigned = explainAutoTeam(baseRequirements({
    template: 'automatic',
    tasks: [task('research-1', {
      role: 'researcher', allowedFiles: [], writeFiles: [], allowedTools: ['read', 'search'], estimatedCost: 1,
      consequential: true,
    })],
    agents: [{ id: 'dev-only', capabilities: ['implementation'] }],
    reviewers: [{ id: 'rev-1', independent: true, available: true }],
  }));
  assert.equal(unassigned.assignment.assignments.length, 0);
  assert.deepEqual(unassigned.assignment.unassigned, [{
    taskId: 'research-1', role: 'researcher', requiredCapabilities: ['research'], reason: 'no_eligible_agent',
  }]);
  assert.equal(unassigned.gates.activationReady, false);
  assert.deepEqual(unassigned.gates.blockers, [{ code: 'plan/task-owner-required', path: 'tasks[0]' }]);
  assert.ok(unassigned.exclusions.some((entry) => entry.scope === 'task'
    && entry.taskId === 'research-1' && entry.code === 'unassigned'));
  assert.equal(unassigned.plan.tasks[0].owner, null);
  assert.deepEqual(unassigned.eligibility.tasks[0].eligibleAgentIds, []);
  assert.deepEqual(unassigned.eligibility.tasks[0].excludedAgents, [{ agentId: 'dev-only', code: 'missing_capability' }]);
  assert.deepEqual(unassigned.waves.map((wave) => wave.tasks), [['research-1']]);
  assert.equal(unassigned.reviewerIndependence.evaluations[0].holdReason, 'author_unassigned');
  assert.equal(unassigned.reviewerIndependence.ready, false);
  assert.deepEqual(unassigned.gates.reviewBlockers, [{ taskId: 'research-1', code: 'author_unassigned' }]);
});

// ---------------------------------------------------------------------------
// 6. Independent-reviewer findings
// ---------------------------------------------------------------------------

test('B3 explain reviewer independence: self-review, unavailable and non-independent candidates are excluded; first eligible is selected; held states are reported', () => {
  const requirements = baseRequirements({
    tasks: [task('t1', { consequential: true })],
    agents: [{ id: 'author-1', capabilities: ['implementation', 'testing'], provider: 'deepseek' }],
    reviewers: [
      { id: 'author-1', independent: true, available: true },
      { id: 'unavailable-r', independent: true, available: false },
      { id: 'non-independent-r', independent: false, available: true },
      { id: 'rev-ok', independent: true, available: true, provider: 'vendor-a' },
      { id: 'rev-ok-2', independent: true, available: true },
    ],
  });
  const out = explainAutoTeam(requirements);
  assert.deepEqual(out.reviewerIndependence.requiredTaskIds, ['t1']);
  assert.equal(out.reviewerIndependence.ready, true);
  const evaluation = out.reviewerIndependence.evaluations[0];
  assert.equal(evaluation.taskId, 't1');
  assert.equal(evaluation.author, 'author-1');
  assert.equal(evaluation.independenceRequired, true);
  assert.equal(evaluation.selectedReviewerId, 'rev-ok');
  assert.equal(evaluation.holdReason, null);
  const candidateCode = (id) => evaluation.candidates.find((entry) => entry.reviewerId === id).code;
  assert.equal(candidateCode('author-1'), 'review/self-review-blocked');
  assert.equal(candidateCode('unavailable-r'), 'reviewer_unavailable');
  assert.equal(candidateCode('non-independent-r'), 'independence_unavailable');
  assert.equal(candidateCode('rev-ok'), 'eligible');
  assert.equal(candidateCode('rev-ok-2'), 'eligible');
  assert.equal(evaluation.candidates.find((entry) => entry.reviewerId === 'rev-ok').eligible, true);
  assert.equal(evaluation.candidates.find((entry) => entry.reviewerId === 'non-independent-r').eligible, false);

  assert.deepEqual(out.exclusions.filter((entry) => entry.scope === 'review'), [
    { scope: 'review', taskId: 't1', reviewerId: 'author-1', code: 'review/self-review-blocked' },
    { scope: 'review', taskId: 't1', reviewerId: 'unavailable-r', code: 'reviewer_unavailable' },
    { scope: 'review', taskId: 't1', reviewerId: 'non-independent-r', code: 'independence_unavailable' },
  ]);
  assert.equal(out.counts.reviewRequired, 1);
  assert.equal(out.counts.reviewReady, 1);
  assert.equal(out.counts.reviewBlocked, 0);
  assert.equal(out.gates.reviewReady, true);
  assert.deepEqual(out.gates.reviewBlockers, []);

  // Selection is deterministic in supplied reviewer order (no hidden sort).
  const swapped = explainAutoTeam({ ...requirements, reviewers: [...requirements.reviewers].reverse() });
  assert.equal(swapped.reviewerIndependence.evaluations[0].selectedReviewerId, 'rev-ok-2');

  // Only self/unavailable/non-independent candidates => held, not ready.
  const held = explainAutoTeam({ ...requirements, reviewers: requirements.reviewers.slice(0, 3) });
  assert.equal(held.reviewerIndependence.ready, false);
  assert.equal(held.reviewerIndependence.evaluations[0].selectedReviewerId, null);
  assert.equal(held.reviewerIndependence.evaluations[0].holdReason, 'no_eligible_reviewer');
  assert.equal(held.gates.reviewReady, false);
  assert.deepEqual(held.gates.reviewBlockers, [{ taskId: 't1', code: 'no_eligible_reviewer' }]);
  assert.equal(held.gates.activationReady, true, 'pure activatePlan precondition is independent of review readiness');

  // No reviewer supplied at all => independence_unavailable.
  const noReviewer = explainAutoTeam({ ...requirements, reviewers: undefined });
  assert.equal(noReviewer.reviewerIndependence.evaluations[0].holdReason, 'independence_unavailable');
  assert.deepEqual(noReviewer.reviewerIndependence.evaluations[0].candidates, []);
  assert.equal(noReviewer.gates.reviewReady, false);
  assert.equal(noReviewer.counts.reviewExclusions, 0);

  // Non-consequential tasks do not require a review evaluation.
  const nonConsequential = explainAutoTeam({ ...requirements, tasks: [task('t1')], reviewers: requirements.reviewers });
  assert.deepEqual(nonConsequential.reviewerIndependence.requiredTaskIds, []);
  assert.deepEqual(nonConsequential.reviewerIndependence.evaluations, []);
  assert.equal(nonConsequential.reviewerIndependence.ready, true);
  assert.equal(nonConsequential.gates.reviewReady, true);
});

// ---------------------------------------------------------------------------
// 7. Purity: no clock/random/network/fs/env reads at runtime, static hygiene
// ---------------------------------------------------------------------------

test('B3 explain purity: no clock/random/network reads during evaluation, no I/O imports, single pure autoTeam import, app.js wiring add-only', () => {
  const source = readFileSync(new URL('../src/autoTeamExplain.js', import.meta.url), 'utf8');
  assert.equal((source.match(/^\s*import\b/gm) ?? []).length, 1, 'exactly one import statement');
  const importStatement = source.match(/^import[\s\S]*?from '([^']+)';/m)?.[1];
  assert.equal(importStatement, '../../../packages/shall-product/src/autoTeam.js');
  for (const pattern of [
    /\bnode:fs\b/, /\bnode:child_process\b/, /\bnode:net\b/, /\bnode:http\b/, /\bnode:https\b/,
    /\bnode:dgram\b/, /\bnode:os\b/, /\bnode:timers\b/, /\bnode:sqlite\b/,
    /\bprocess\.env\b/, /\bprocess\.cwd\b/, /\bfetch\s*\(/, /\bDate\.now\b/, /\bnew\s+Date\b/,
    /\bMath\.random\b/, /\bsetTimeout\b/, /\bsetInterval\b/, /\brequire\s*\(/, /\beval\s*\(/,
    /\bnew\s+Function\b/, /\bcreateHash\b/, /\bcrypto\b/, /\bconsole\./,
  ]) {
    assert.equal(pattern.test(source), false, `autoTeamExplain.js must not contain ${pattern}`);
  }

  const saved = { now: Date.now, random: Math.random, fetch: globalThis.fetch };
  let out;
  try {
    Date.now = () => { throw new Error('clock must not be read'); };
    Math.random = () => { throw new Error('randomness must not be read'); };
    globalThis.fetch = () => { throw new Error('network must not be read'); };
    out = explainAutoTeam(baseRequirements());
  } finally {
    Date.now = saved.now;
    Math.random = saved.random;
    globalThis.fetch = saved.fetch;
  }
  assert.equal(out.schema, AUTO_TEAM_EXPLANATION_SCHEMA);

  // app.js: one add-only import extension + one registration call, no new route
  // literal (the path lives in this module), no additional line count.
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const importMentions = app.match(/registerAutoTeamExplainRoute/g) ?? [];
  assert.equal(importMentions.length, 2, 'one import binding and one registration call');
  assert.ok(app.includes("import { registerAutoTeamExplainRoute } from './autoTeamExplain.js';"));
  assert.ok(app.includes('registerAutoTeamExplainRoute(app);'));
  assert.equal(app.includes(AUTO_TEAM_EXPLAIN_PATH), false, 'the route path is not duplicated in app.js');
});

// ---------------------------------------------------------------------------
// 8. Real createApp HTTP route (no auth configured)
// ---------------------------------------------------------------------------

async function httpCall(app, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

function dbFootprint(db) {
  const tables = tableNames(db);
  const counts = {};
  for (const name of tables) {
    const safe = String(name).replace(/"/g, '""');
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${safe}"`).get().c;
  }
  const settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  return JSON.stringify({ tables, counts, settings });
}

test('B3 explain HTTP: GET-only 404 for other methods, 200 deterministic projection, strict 400 codes, no DB mutation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-b3-explain-http-'));
  const runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => T, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
    pluginConnectionVaultFactory: () => { throw new Error('W732B3: plugin credential vault must never be created'); },
  });
  try {
    const { app, db } = runtime;
    const requirements = baseRequirements();
    const footprint = dbFootprint(db);
    const expected = explainAutoTeam(requirements);
    const query = queryFor(requirements);

    const first = await httpCall(app, 'GET', `${AUTO_TEAM_EXPLAIN_PATH}?${query}`);
    assert.equal(first.status, 200, first.text.slice(0, 500));
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.deepEqual(first.body, expected);
    assert.equal(first.text, JSON.stringify(expected));
    const second = await httpCall(app, 'GET', `${AUTO_TEAM_EXPLAIN_PATH}?${query}`);
    assert.equal(second.status, 200);
    assert.equal(second.text, first.text, 'repeat GET is byte-identical');
    assert.equal(dbFootprint(db), footprint, 'valid explain GET leaves every table byte-identical');

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await httpCall(app, method, `${AUTO_TEAM_EXPLAIN_PATH}?${query}`, { requirements });
      assert.equal(res.status, 404, `${method} must have no route (GET-only)`);
    }

    const errorCases = [
      [AUTO_TEAM_EXPLAIN_PATH, 'auto_team_explain/missing_requirements'],
      [`${AUTO_TEAM_EXPLAIN_PATH}?ownerId=${SENTINEL}`, 'auto_team_explain/unknown_query_field'],
      [`${AUTO_TEAM_EXPLAIN_PATH}?requirements=${encodeURIComponent('{}')}&requirements=${encodeURIComponent('{}')}`, 'auto_team_explain/duplicate_query_field'],
      [`${AUTO_TEAM_EXPLAIN_PATH}?requirements=${encodeURIComponent(`{"goal":"${SENTINEL}`)}`, 'auto_team_explain/invalid_json'],
      [`${AUTO_TEAM_EXPLAIN_PATH}?requirements=${'x'.repeat(LIMITS.maxJsonFieldLength + 1)}`, 'auto_team_explain/value_too_long'],
      [`${AUTO_TEAM_EXPLAIN_PATH}?${queryFor({ ...requirements, extra: SENTINEL })}`, 'auto_team_explain/unknown_field'],
      [`${AUTO_TEAM_EXPLAIN_PATH}?${queryFor({ ...requirements, tasks: [task(SENTINEL, { deliverable: '' })] })}`, 'auto_team_explain/invalid_text'],
    ];
    for (const [path, code] of errorCases) {
      const res = await httpCall(app, 'GET', path);
      assert.equal(res.status, 400, `${code} must be a 400`);
      assert.equal(res.body.code, code);
      assert.equal(typeof res.body.error, 'string');
      assert.equal(res.text.includes(SENTINEL), false, `${code} must not echo rejected input`);
    }

    const cyclic = await httpCall(app, 'GET', `${AUTO_TEAM_EXPLAIN_PATH}?${queryFor(baseRequirements({
      tasks: [
        task(SENTINEL, { dependsOn: [`${SENTINEL}-b`] }),
        task(`${SENTINEL}-b`, { dependsOn: [SENTINEL] }),
      ],
    }))}`);
    assert.equal(cyclic.status, 400);
    assert.equal(cyclic.body.code, 'dependency/cycle');
    assert.ok(Array.isArray(cyclic.body.reasons));
    assert.ok(cyclic.body.reasons.some((reason) => reason.code === 'dependency/cycle'));
    assert.equal(cyclic.text.includes(SENTINEL), false);

    const deniedByDefault = await httpCall(app, 'GET', `${AUTO_TEAM_EXPLAIN_PATH}?${queryFor(baseRequirements({
      envelope: { ...ENVELOPE, allowedTools: ['read'] },
    }))}`);
    assert.equal(deniedByDefault.status, 400);
    assert.equal(deniedByDefault.body.code, 'plan/tool-not-allowed');

    assert.equal(dbFootprint(db), footprint, 'every explain call (success and 400) leaves the DB byte-identical');
    const stateKeys = db.prepare('SELECT key FROM workforce_settings ORDER BY key').all().map((row) => row.key);
    assert.equal(stateKeys.some((key) => key.startsWith('v7.team.plan.')), false, 'no plan rows were created');
    assert.equal(stateKeys.filter((key) => key === 'v7.team.state.v1').length, 1);
  } finally {
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 9. Central owner auth gate: 401 / 403 / 200, owner non-GET 404
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w732b3.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w732', 'b3', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43172/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w732b3', email: 'w732b3-owner@example.invalid', email_verified: true,
  name: 'W732B3 Owner', picture: 'https://example.invalid/w732b3-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w732b3', email: 'w732b3-second@example.invalid', email_verified: true,
  name: 'W732B3 Second', picture: 'https://example.invalid/w732b3-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function authHttpCall(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

async function signIn(app, { params = {} } = {}) {
  const start = await authHttpCall(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${start.text.slice(0, 300)}`);
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(start.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w732b3-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w732b3-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w732b3-synthetic-test-identity' },
  });
}

async function withAuthRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-b3-explain-auth-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => T, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W732B3: plugin credential vault must never be created'); },
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w732b3_second', ?, 'W732B3 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w732b3_second', ?, ?, 'W732B3 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w732b3_second', 'u_w732b3_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w732b3_second', 'o_w732b3_second', 'W732B3 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w732b3_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({ runtime, app, db, bootstrap, dir, owner, second });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

test('B3 explain auth: central owner gate 401/403/200, non-owner POST denied first, owner non-GET 404, read-only across auth requests', async () => {
  await withAuthRuntime(async ({ app, db, owner, second }) => {
    const requirements = baseRequirements();
    const path = `${AUTO_TEAM_EXPLAIN_PATH}?${queryFor(requirements)}`;
    const footprint = dbFootprint(db);

    let res = await authHttpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.plan, undefined);

    res = await authHttpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.plan, undefined);

    res = await authHttpCall(app, 'POST', path, { cookie: second.cookie, body: { requirements } });
    assert.equal(res.status, 403, 'non-owner is denied before the method branch');

    res = await authHttpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, AUTO_TEAM_EXPLANATION_SCHEMA);
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.executionAuthorized, false);
    assert.deepEqual(res.body, explainAutoTeam(requirements));

    res = await authHttpCall(app, 'POST', path, { cookie: owner.cookie, body: { requirements } });
    assert.equal(res.status, 404, 'owner non-GET has no route (GET-only)');
    res = await authHttpCall(app, 'DELETE', path, { cookie: owner.cookie });
    assert.equal(res.status, 404);

    res = await authHttpCall(app, 'GET', `${AUTO_TEAM_EXPLAIN_PATH}?ownerId=${SENTINEL}`, { cookie: owner.cookie });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'auto_team_explain/unknown_query_field');
    assert.equal(res.text.includes(SENTINEL), false);

    res = await authHttpCall(app, 'GET', path, {
      cookie: owner.cookie, headers: { 'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'principal/self-asserted-identity');

    assert.equal(dbFootprint(db), footprint, 'auth/method/400/200 explain calls leave the DB byte-identical');
  });
});

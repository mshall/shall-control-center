// V7.1 P0-01 extraction parity — structural boundaries for the Queue/Goals
// extraction. These tests do NOT re-pin the HTTP/DB contract (that stays in
// v7-p002-queue-goals-characterization.test.js, unchanged); they pin the
// module boundary: exact route manifest moved, no duplicate handlers/helpers,
// no app.js import/cycle, no HTTP in the Goals use-case module, bounded module
// size, and the explicit use-case/port contracts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPromptQueueUseCases } from '../src/promptQueueUseCases.js';
import { createGoalUseCases } from '../src/goalUseCases.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(DIR, '../src');
const read = (name) => fs.readFileSync(path.join(SRC, name), 'utf8');
const lines = (text) => text.split('\n').length;

const APP_BASELINE_LINES = 18271; // app.js at base 9b70d45 (wc -l)
const APP = read('app.js');
const QUEUE_USE = read('promptQueueUseCases.js');
const QUEUE_ROUTES = read('promptQueueRoutes.js');
const GOAL_USE = read('goalUseCases.js');
const GOAL_ROUTES = read('goalRoutes.js');
const NEW_FILES = ['promptQueueUseCases.js', 'promptQueueRoutes.js', 'goalUseCases.js', 'goalRoutes.js'];

const PROMPT_MANIFEST = [
  'POST /api/v1/prompts', 'GET /api/v1/prompts', 'POST /api/v1/prompts/:id/cancel',
  'PATCH /api/v1/prompts/:id', 'GET /api/v1/prompts/:id/revisions', 'PATCH /api/v1/prompts/:id/backlog',
  'PATCH /api/v1/prompts/:id/priority', 'POST /api/v1/prompts/:id/release', 'POST /api/v1/prompts/:id/pause',
  'POST /api/v1/prompts/:id/retry', 'GET /api/v1/prompts/:id', 'PATCH /api/v1/prompts/:id/queue',
  'DELETE /api/v1/prompts/:id/queue', 'POST /api/v1/prompts/:id/queue/delete',
  'POST /api/v1/prompts/:id/queue/restore', 'POST /api/v1/prompts/:id/send-now',
  'GET /api/v1/prompts/:id/progress', 'POST /api/v1/prompts/:id/criteria', 'GET /api/v1/prompts/:id/events',
  'POST /api/v1/prompts/:id/requirements', 'GET /api/v1/prompts/:id/traceability',
];
const GOAL_MANIFEST = [
  'GET /api/v1/goals', 'POST /api/v1/goals', 'GET /api/v1/goals/:id', 'POST /api/v1/goals/:id/revise',
  'POST /api/v1/goals/:id/activate', 'POST /api/v1/goals/:id/pause', 'POST /api/v1/goals/:id/resume',
  'DELETE /api/v1/goals/:id', 'POST /api/v1/goals/:id/delete', 'POST /api/v1/goals/:id/restore',
  'POST /api/v1/goals/:id/attach', 'POST /api/v1/goals/:id/detach', 'POST /api/v1/goals/:id/evidence',
  'POST /api/v1/goals/:id/verify', 'GET /api/v1/goals/:id/progress', 'POST /api/v1/goals/:id/transition',
  'POST /api/v1/goals/:id/complete', 'POST /api/v1/goals/:id/archive', 'GET /api/v1/goals/:id/history',
  'GET /api/v1/goals/:id/integrity', 'POST /api/v1/goals/:id/meet-checkpoint', 'POST /api/v1/goals/:id/approve',
];

const routeRegistrations = (text) => [...text.matchAll(
  /app\.(get|post|patch|delete)\(\s*['"`](\/api\/v1\/(?:prompts|goals)[^'"`]*)['"`]/g,
)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);

const filesFor = (files) => files.map((name) => ({ name, text: read(name) }));
const countMatches = (text, re) => (text.match(re) ?? []).length;
const localImport = /from\s+['"]\.\/[^'"]+\.js['"]/g;

test('V7.1 P0-01 extraction: exact 21 prompt + 22 Goal route manifest moved out of app.js', () => {
  assert.deepEqual(routeRegistrations(QUEUE_ROUTES).sort(), [...PROMPT_MANIFEST].sort());
  assert.deepEqual(routeRegistrations(GOAL_ROUTES).sort(), [...GOAL_MANIFEST].sort());
  assert.equal(routeRegistrations(APP).length, 0, 'app.js must not register prompt/Goal routes anymore');

  // No duplicate route registration across all three files (21+22 exactly once).
  const all = [...routeRegistrations(APP), ...routeRegistrations(QUEUE_ROUTES), ...routeRegistrations(GOAL_ROUTES)];
  assert.equal(all.length, 43);
  assert.equal(new Set(all).size, 43);

  // app.js wires both route modules and both use-case factories.
  assert.match(APP, /import \{ registerPromptQueueRoutes \} from '\.\/promptQueueRoutes\.js';/);
  assert.match(APP, /import \{ registerGoalRoutes \} from '\.\/goalRoutes\.js';/);
  assert.match(APP, /import \{ createPromptQueueUseCases \} from '\.\/promptQueueUseCases\.js';/);
  assert.match(APP, /import \{ createGoalUseCases \} from '\.\/goalUseCases\.js';/);
  assert.match(APP, /registerPromptQueueRoutes\(app, \{/);
  assert.match(APP, /registerGoalRoutes\(app, \{/);
  assert.match(APP, /createPromptQueueUseCases\(\{/);
  assert.match(APP, /createGoalUseCases\(\{/);
});

test('V7.1 P0-01 extraction: real app.js line reduction and bounded new modules', () => {
  const appLines = lines(APP);
  assert.ok(appLines < 16500, `app.js must be < 16500 lines (is ${appLines})`);
  assert.ok(appLines < APP_BASELINE_LINES, 'app.js must be smaller than the 9b70d45 baseline');
  assert.equal(lines(QUEUE_ROUTES) < 1200, true, `promptQueueRoutes.js is ${lines(QUEUE_ROUTES)} lines`);
  assert.equal(lines(QUEUE_USE) < 1200, true, `promptQueueUseCases.js is ${lines(QUEUE_USE)} lines`);
  assert.ok(lines(GOAL_USE) < 1200);
  assert.ok(lines(GOAL_ROUTES) < 1200);
  // The route module is transport; domain orchestration is in the use-case module.
  assert.ok(lines(QUEUE_ROUTES) < lines(QUEUE_USE) + 500);
});

test('V7.1 P0-01 extraction: boundaries/imports stay acyclic and HTTP-free where required', () => {
  for (const { name, text } of filesFor(NEW_FILES)) {
    assert.doesNotMatch(text, /from\s+['"][^'"]*\/app\.js['"]/, `${name} must not import app.js`);
    assert.doesNotMatch(text, /import\s*\(/, `${name} must not dynamically import app.js or lazily hide a cycle`);
    const relative = text.match(localImport) ?? [];
    assert.equal(relative.length, 0, `${name} must not import another local runtime module (would risk a cycle): ${relative}`);
  }
  assert.doesNotMatch(QUEUE_USE, /from\s+['"]hono['"]|new Hono|\.req\.|fetch\s*\(/);
  assert.doesNotMatch(QUEUE_USE, /app\.(get|post|patch|delete)\(/);
  // Goals use cases are pure orchestration: no HTTP context, no SQL, no fetch.
  assert.doesNotMatch(GOAL_USE, /from\s+['"]hono['"]|new Hono|c\.req|c\.json|fetch\s*\(/);
  assert.doesNotMatch(GOAL_USE, /db\.prepare|\.prepare\(/);
  assert.doesNotMatch(GOAL_USE, /app\.(get|post|patch|delete)\(/);
  // Route modules are the only Hono-facing layer among the new files.
  assert.doesNotMatch(GOAL_ROUTES, /from\s+['"]hono['"]|new Hono/);
  assert.match(QUEUE_ROUTES, /app\.(get|post|patch|delete)\(/);
  assert.match(GOAL_ROUTES, /app\.(get|post|patch|delete)\(/);
});

test('V7.1 P0-01 extraction: canonical helpers are defined exactly once and not duplicated', () => {
  const all = filesFor(['app.js', ...NEW_FILES]);
  const once = (name) => {
    const def = new RegExp(`(?:const|let|function|class)\\s+${name}\\b`, 'g');
    const hits = all.map(({ name: file, text }) => ({ file, n: countMatches(text, def) })).filter((h) => h.n);
    assert.equal(hits.length, 1, `${name} must be defined in exactly one file: ${JSON.stringify(hits)}`);
    assert.equal(hits[0].n, 1, `${name} defined more than once in ${hits[0].file}`);
    return hits[0].file;
  };
  // Queue helpers/use cases live in promptQueueUseCases.js.
  for (const name of [
    'QueueError', 'queueErrorResponse', 'queueCounts', 'promptDispatchBlockers', 'promptHoldBlockers',
    'holdQueuedPromptForBlockers', 'holdQueuedPromptsForGoal', 'releaseGoalHeldPrompts',
    'promptQueuePositions', 'queueCommandReplay', 'attemptImmediateClaim', 'queueLaneStatus',
    'createAndClaimParallelFork', 'claimNotAcquiredConflict',
  ]) assert.equal(once(name), 'promptQueueUseCases.js', name);
  // Goal orchestration lives in goalUseCases.js.
  for (const name of ['goalCreateTarget', 'goalAfterStateChange', 'goalProgress', 'attachGoal', 'detachGoal'])
    assert.equal(once(name), 'goalUseCases.js', name);

  // app.js no longer contains the removed handler bodies.
  for (const needle of [
    'const queueDeleteHandler =', "app.post('/api/v1/prompts'", "app.get('/api/v1/prompts'",
    "app.post('/api/v1/goals'", "app.get('/api/v1/goals'", 'const goalCreateTarget =',
  ]) assert.equal(APP.includes(needle), false, `app.js still contains ${needle}`);

  // app.js still owns composition/auth: it wires the queue port into Goals.
  assert.match(APP, /holdPromptsForGoalAttach: promptQueue\.holdPromptsForGoalAttach/);
  assert.match(APP, /releasePromptsForGoalDetach: promptQueue\.releasePromptsForGoalDetach/);
  assert.match(APP, /accessibleGoalIds: \(authContext\) => authzAccessibleIds\(authContext, 'goal', 'read'\)/);
});

test('V7.1 P0-01 extraction: explicit use-case contracts expose the expected ports', () => {
  const noop = () => {};
  const queue = createPromptQueueUseCases({
    db: {}, goals: {}, GoalError: class GoalError extends Error {}, scheduler: {},
    bootstrap: { owner: { id: 'owner_contract' } }, readToolSelection: noop, pickConversationModel: noop,
    emergencyControl: { checkDispatch: () => ({ allowed: true }) }, pushStep: noop,
    queueUndoWindowMs: 60000, queueCancelAckTimeoutMs: 5000,
    createExecutionContext: noop, persistExecutionContext: noop, principalExecutionBasis: noop,
    productError: noop,
  });
  for (const name of [
    'queueCounts', 'promptDispatchBlockers', 'promptHoldBlockers', 'holdQueuedPromptsForGoal',
    'releaseGoalHeldPrompts', 'holdPromptsForGoalAttach', 'releasePromptsForGoalDetach',
    'queueCommandReplay', 'queueCommandWrite', 'attemptImmediateClaim', 'queueLaneStatus',
    'promptQueuePositions', 'createAndClaimParallelFork', 'armRunNextWatcher', 'claimNotAcquiredConflict',
  ]) assert.equal(typeof queue[name], 'function', `queue contract: ${name}`);

  const calls = [];
  const goals = {
    list: ({ actorId, includeArchived }) => ({ items: [{ id: 'g1', actorId, includeArchived }, { id: 'g2' }], total: 2 }),
    attach: (input) => { calls.push(['attach', input]); return { id: 'att1', duplicate: false }; },
    detach: (input) => { calls.push(['detach', input]); return [{ id: 'att1', promptRunId: 'pr_1' }]; },
    get: ({ goalId }) => ({ id: goalId }),
  };
  const goalQueue = {
    holdQueuedPromptsForGoal: (goalId, reason) => { calls.push(['hold', goalId, reason]); return 2; },
    releaseGoalHeldPrompts: (goalId) => { calls.push(['release', goalId]); return 1; },
    holdPromptsForGoalAttach: (input) => { calls.push(['attachHold', input]); return ['pr_1']; },
    releasePromptsForGoalDetach: (input) => { calls.push(['detachRelease', input]); return 1; },
  };
  const use = createGoalUseCases({
    goals, queueFail: (status, code, message) => { const e = new Error(message); e.status = status; e.code = code; throw e; },
    workspaceLifecycle: {}, getProject: () => null, getWorkspace: () => null, queue: goalQueue,
  });
  for (const name of [
    'createGoal', 'listGoals', 'getGoal', 'reviseGoal', 'activateGoal', 'pauseGoal', 'resumeGoal',
    'deleteGoal', 'restoreGoal', 'attachGoal', 'detachGoal', 'addEvidence', 'verifyCriterion',
    'goalProgress', 'transitionGoal', 'completeGoal', 'archiveGoal', 'historyGoal', 'integrityGoal',
    'meetCheckpoint', 'approveGoal',
  ]) assert.equal(typeof use[name], 'function', `goal contract: ${name}`);

  const filtered = use.listGoals({ actorId: 'u1', accessibleGoalIds: ['g1'] });
  assert.deepEqual(filtered.items.map((g) => g.id), ['g1']);
  assert.equal(filtered.total, 1, 'authz-filtered total must equal filtered count');
  assert.equal(use.listGoals({ actorId: 'u1', accessibleGoalIds: null }).total, 2);

  const attached = use.attachGoal({ goalId: 'g1', actorId: 'u1', promptRunId: 'pr_1' });
  assert.deepEqual(attached.heldPromptIds, ['pr_1']);
  assert.deepEqual(calls.at(-1), ['attachHold', { promptRunId: 'pr_1', conversationId: null }]);
  const detached = use.detachGoal({ goalId: 'g1', actorId: 'u1', body: { promptRunId: 'pr_1' } });
  assert.equal(detached.releasedPromptCount, 1);
  assert.equal(calls.at(-1)[0], 'detachRelease');
  assert.equal(calls.at(-1)[1].goalId, 'g1');

  assert.throws(() => use.createGoal({ actorId: 'u1', body: {}, authConfigured: false }), (error) => error.code === 'goals/workspace-required');
});

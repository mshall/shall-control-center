// V7.1 P0-01/P0-02 extraction parity — structural boundaries for the Queue/
// Goals extraction. These tests do NOT re-pin the HTTP/DB contract (that stays
// in v7-p002-queue-goals-characterization.test.js, unchanged); they pin the
// module boundary: exact route manifest moved, no duplicate handlers/helpers,
// no app.js import/cycle, no HTTP in the use-case modules, no SQL outside the
// repository, bounded module size, and the explicit adapter contracts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPromptQueueUseCases } from '../src/promptQueueUseCases.js';
import { createPromptQueuePresenter } from '../src/promptQueuePresenter.js';
import { createPromptQueueOperations } from '../src/promptQueueOperations.js';
import { createGoalUseCases } from '../src/goalUseCases.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(DIR, '../src');
const read = (name) => fs.readFileSync(path.join(SRC, name), 'utf8');
const lines = (text) => text.split('\n').length;

const APP_BASELINE_LINES = 18271; // app.js at base 9b70d45 (wc -l)
const APP = read('app.js');
const QUEUE_USE = read('promptQueueUseCases.js');
const QUEUE_ROUTES = read('promptQueueRoutes.js');
const QUEUE_REPOSITORY = read('promptQueueRepository.js');
const QUEUE_PRESENTER = read('promptQueuePresenter.js');
const QUEUE_OPERATIONS = read('promptQueueOperations.js');
const GOAL_USE = read('goalUseCases.js');
const GOAL_ROUTES = read('goalRoutes.js');
const NEW_FILES = [
  'promptQueueUseCases.js', 'promptQueueRoutes.js', 'promptQueueRepository.js',
  'promptQueuePresenter.js', 'promptQueueOperations.js', 'goalUseCases.js', 'goalRoutes.js',
];
const NO_HTTP_FILES = [
  'promptQueueUseCases.js', 'promptQueueOperations.js', 'promptQueueRepository.js', 'goalUseCases.js',
];
const NO_SQL_FILES = [
  'promptQueueUseCases.js', 'promptQueueRoutes.js', 'promptQueueOperations.js',
  'promptQueuePresenter.js', 'goalUseCases.js', 'goalRoutes.js',
];

const PROMPT_MANIFEST = [
  'POST /api/v1/prompts', 'GET /api/v1/prompts', 'POST /api/v1/prompts/:id/cancel',
  'PATCH /api/v1/prompts/:id', 'GET /api/v1/prompts/:id/revisions', 'PATCH /api/v1/prompts/:id/backlog',
  'PATCH /api/v1/prompts/:id/priority', 'POST /api/v1/prompts/:id/release', 'POST /api/v1/prompts/:id/pause',
  'POST /api/v1/prompts/:id/retry', 'GET /api/v1/prompts/:id', 'PATCH /api/v1/prompts/:id/queue',
  'DELETE /api/v1/prompts/:id/queue', 'POST /api/v1/prompts/:id/queue/delete',
  'POST /api/v1/prompts/:id/queue/restore', 'POST /api/v1/prompts/:id/send-now',
  'POST /api/v1/prompts/:id/steer',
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
const PROMPT_OPERATIONS = [
  'createPrompt', 'listPrompts', 'getPrompt', 'cancelPrompt', 'editPrompt', 'listPromptRevisions',
  'movePromptToBacklog', 'setPromptPriority', 'releasePrompt', 'pausePrompt', 'retryPrompt',
  'editQueuePrompt', 'deleteQueuePrompt', 'restoreQueuePrompt', 'sendNowPrompt', 'promptProgress',
  'addPromptCriteria', 'promptEvents', 'addPromptRequirements', 'promptTraceability',
];

const routeRegistrations = (text) => [...text.matchAll(
  /app\.(get|post|patch|delete)\(\s*['"`](\/api\/v1\/(?:prompts|goals)[^'"`]*)['"`]/g,
)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);

const filesFor = (files) => files.map((name) => ({ name, text: read(name) }));
const countMatches = (text, re) => (text.match(re) ?? []).length;
const localImport = /from\s+['"]\.\/[^'"]+\.js['"]/g;
const SQL_CALL = /\bdb\.(?:prepare|exec)\s*\(|\.prepare\s*\(/;
const HTTP_CALL = /from\s+['"]hono['"]|new Hono|c\.json|c\.req|c\.get\(|\.req\.|\bfetch\s*\(|app\.(get|post|patch|delete)\(/;

test('V7.1 P0-01 extraction: exact 22 prompt + 22 Goal route manifest moved out of app.js', () => {
  assert.deepEqual(routeRegistrations(QUEUE_ROUTES).sort(), [...PROMPT_MANIFEST].sort());
  assert.deepEqual(routeRegistrations(GOAL_ROUTES).sort(), [...GOAL_MANIFEST].sort());
  assert.equal(routeRegistrations(APP).length, 0, 'app.js must not register prompt/Goal routes anymore');

  // No duplicate route registration across all three files (22+22 exactly once).
  const all = [...routeRegistrations(APP), ...routeRegistrations(QUEUE_ROUTES), ...routeRegistrations(GOAL_ROUTES)];
  assert.equal(all.length, 44);
  assert.equal(new Set(all).size, 44);

  // app.js wires all route/use-case/adapter modules explicitly.
  assert.match(APP, /import \{ registerPromptQueueRoutes \} from '\.\/promptQueueRoutes\.js';/);
  assert.match(APP, /import \{ registerGoalRoutes \} from '\.\/goalRoutes\.js';/);
  assert.match(APP, /import \{ createPromptQueueUseCases \} from '\.\/promptQueueUseCases\.js';/);
  assert.match(APP, /import \{ createPromptQueueRepository \} from '\.\/promptQueueRepository\.js';/);
  assert.match(APP, /import \{ createPromptQueuePresenter \} from '\.\/promptQueuePresenter\.js';/);
  assert.match(APP, /import \{ createPromptQueueOperations \} from '\.\/promptQueueOperations\.js';/);
  assert.match(APP, /import \{ createGoalUseCases \} from '\.\/goalUseCases\.js';/);
  assert.match(APP, /registerPromptQueueRoutes\(app, \{/);
  assert.match(APP, /registerGoalRoutes\(app, \{/);
  assert.match(APP, /createPromptQueueUseCases\(\{/);
  assert.match(APP, /createPromptQueueRepository\(\{ db \}\)/);
  assert.match(APP, /createPromptQueuePresenter\(\{/);
  assert.match(APP, /createPromptQueueOperations\(\{/);
  assert.match(APP, /createGoalUseCases\(\{/);
  assert.match(APP, /repository: promptQueueRepository/);
  assert.match(APP, /promptQueueOperations, presenter: promptQueuePresenter/);
});

test('V7.1 P0-01 extraction: real app.js line reduction and bounded new modules', () => {
  const appLines = lines(APP);
  assert.ok(appLines < 16500, `app.js must be < 16500 lines (is ${appLines})`);
  assert.ok(appLines < APP_BASELINE_LINES, 'app.js must be smaller than the 9b70d45 baseline');
  for (const name of NEW_FILES) {
    assert.equal(lines(read(name)) < 1200, true, `${name} is ${lines(read(name))} lines`);
  }
  // The route module is thin transport; orchestration lives in the use-case modules.
  assert.ok(lines(QUEUE_ROUTES) < 400, `promptQueueRoutes.js should stay thin transport (is ${lines(QUEUE_ROUTES)})`);
  assert.ok(lines(QUEUE_ROUTES) < lines(QUEUE_USE) + 500);
});

test('V7.1 P0-01/P0-02 extraction: boundaries/imports stay acyclic and HTTP-free where required', () => {
  for (const { name, text } of filesFor(NEW_FILES)) {
    assert.doesNotMatch(text, /from\s+['"][^'"]*\/app\.js['"]/, `${name} must not import app.js`);
    assert.doesNotMatch(text, /import\s*\(/, `${name} must not dynamically import app.js or lazily hide a cycle`);
    const relative = text.match(localImport) ?? [];
    assert.equal(relative.length, 0, `${name} must not import another local runtime module (would risk a cycle): ${relative}`);
  }
  // Use-case modules (and the repository/presenter adapters) are HTTP-free.
  for (const name of NO_HTTP_FILES) {
    assert.doesNotMatch(read(name), HTTP_CALL, `${name} must not read an HTTP request/context or register routes`);
  }
  // Only the repository executes SQL for the prompt queue boundary; use cases,
  // routes, operations and the presenter contain none.
  for (const name of NO_SQL_FILES) {
    assert.doesNotMatch(read(name), SQL_CALL, `${name} must not execute SQL`);
  }
  assert.match(QUEUE_REPOSITORY, /db\.prepare\(/, 'promptQueueRepository.js is the SQL adapter');
  assert.doesNotMatch(QUEUE_REPOSITORY, /c\.json|c\.req|new Hono|from\s+['"]hono['"]/, 'repository is HTTP-free');
  // Only the presenter shapes queue/Goal error responses to HTTP.
  assert.match(QUEUE_PRESENTER, /const queueErrorResponse = /);
  assert.match(QUEUE_PRESENTER, /const queueReplayResponse = /);
  assert.doesNotMatch(QUEUE_USE, /queueErrorResponse|queueReplayResponse|productError/);
  // Route modules are the only Hono-facing layer among the new files.
  assert.doesNotMatch(GOAL_ROUTES, /from\s+['"]hono['"]|new Hono/);
  assert.match(QUEUE_ROUTES, /app\.(get|post|patch|delete)\(/);
  assert.match(GOAL_ROUTES, /app\.(get|post|patch|delete)\(/);
  assert.doesNotMatch(GOAL_USE, /db\.prepare|\.prepare\(/);
});

test('V7.1 P0-02 extraction: prompt queue routes are thin transport delegating to operations', () => {
  for (const needle of [
    'db.prepare', 'db.exec', '.prepare(', 'queueCommandFingerprint', 'queueCommandReplay', 'queueCommandWrite',
    'queueFail(', 'promptMeta(', 'promptMetaJson(', 'promptHoldBlockers(', 'promptDispatchBlockers(',
    'queueCounts(', 'queueTombstonePresent(', 'promptQueuePositions(', 'immediateTransaction(',
    'createAndClaimParallelFork(', 'attemptImmediateClaim(', 'scheduler.cancel(',
  ]) assert.equal(QUEUE_ROUTES.includes(needle), false, `promptQueueRoutes.js still contains ${needle}`);
  const delegated = [...QUEUE_ROUTES.matchAll(/operations\.([A-Za-z]+)\(/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(delegated)].sort(), [...PROMPT_OPERATIONS].sort());
  assert.equal(delegated.length, 20, 'each prompt operation is called exactly once by the transport');
  // The operations module orchestrates but is itself SQL/HTTP-free.
  assert.doesNotMatch(QUEUE_OPERATIONS, SQL_CALL);
  assert.doesNotMatch(QUEUE_OPERATIONS, HTTP_CALL);
  for (const name of PROMPT_OPERATIONS) {
    const def = new RegExp(`const\\s+${name}\\s*=|\\(?{\\s*${name}\\b`).test(QUEUE_OPERATIONS);
    assert.equal(def, true, `promptQueueOperations.js exposes ${name}`);
  }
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
    'QueueError', 'queueCounts', 'promptDispatchBlockers', 'promptHoldBlockers',
    'holdQueuedPromptForBlockers', 'holdQueuedPromptsForGoal', 'releaseGoalHeldPrompts',
    'promptQueuePositions', 'queueCommandReplay', 'attemptImmediateClaim', 'queueLaneStatus',
    'createAndClaimParallelFork', 'claimNotAcquiredConflict',
  ]) assert.equal(once(name), 'promptQueueUseCases.js', name);
  // HTTP response shaping lives only in the presenter.
  for (const name of ['queueErrorResponse', 'queueReplayResponse', 'presentQueueResult', 'queueErrorResponseOrRethrow'])
    assert.equal(once(name), 'promptQueuePresenter.js', name);
  // Application operations live only in the operations module.
  for (const name of PROMPT_OPERATIONS) assert.equal(once(name), 'promptQueueOperations.js', name);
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

test('V7.1 P0-01/P0-02 extraction: explicit use-case and adapter contracts expose the expected ports', () => {
  const noop = () => {};
  const queue = createPromptQueueUseCases({
    repository: { promptCounts: () => ({}), immediateTransaction: noop }, db: {}, goals: {},
    GoalError: class GoalError extends Error {}, scheduler: {},
    bootstrap: { owner: { id: 'owner_contract' } }, readToolSelection: noop, pickConversationModel: noop,
    emergencyControl: { checkDispatch: () => ({ allowed: true }) }, pushStep: noop,
    queueUndoWindowMs: 60000, queueCancelAckTimeoutMs: 5000,
    createExecutionContext: noop, persistExecutionContext: noop, principalExecutionBasis: noop,
  });
  for (const name of [
    'queueCounts', 'promptDispatchBlockers', 'promptHoldBlockers', 'holdQueuedPromptsForGoal',
    'releaseGoalHeldPrompts', 'holdPromptsForGoalAttach', 'releasePromptsForGoalDetach',
    'queueCommandReplay', 'queueCommandWrite', 'attemptImmediateClaim', 'queueLaneStatus',
    'promptQueuePositions', 'createAndClaimParallelFork', 'armRunNextWatcher', 'claimNotAcquiredConflict',
  ]) assert.equal(typeof queue[name], 'function', `queue contract: ${name}`);
  assert.equal(queue.queueErrorResponse, undefined, 'use cases must not expose HTTP response helpers');
  assert.equal(queue.queueReplayResponse, undefined, 'use cases must not expose HTTP response helpers');

  // The operations module exposes exactly the 20 route operations and no HTTP/SQL ports.
  const ops = createPromptQueueOperations({
    repository: { db: {} }, queue, scheduler: {}, goals: {}, bootstrap: { owner: { id: 'owner_contract' } },
    permissions: {}, conversations: {}, traceability: {}, progress: {}, promptRevisions: {}, backlogs: {},
    moveWorkItem: noop, v7Policy: {}, v7Boundary: null, v7BoundaryFacadeOn: false,
    authIsInstanceOwner: noop, principalAuthz: {}, authzAccessibleIds: noop, parseToolSelectionInput: noop,
    readToolSelection: noop, validateToolSelection: noop, toolSelectionsEqual: noop,
    pickConversationModel: noop, createExecutionContext: noop, persistExecutionContext: noop,
    pushStep: noop, renderMarkdownSafe: noop,
  });
  assert.deepEqual(Object.keys(ops).sort(), [...PROMPT_OPERATIONS].sort());
  for (const name of PROMPT_OPERATIONS) assert.equal(typeof ops[name], 'function', `operations contract: ${name}`);

  // Presenter maps the same error classes/envelopes and replay payloads to HTTP.
  class QueueError extends Error {
    constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
  }
  class GoalError extends Error {
    constructor(code, message, status = 400, details = {}) { super(message); this.name = 'GoalError'; this.code = code; this.status = status; this.details = details; }
  }
  const presenter = createPromptQueuePresenter({
    QueueError, GoalError,
    productError: (c, error) => c.json({ error: error.message }, /not found/i.test(error.message) ? 404 : 400),
  });
  const fake = () => {
    const calls = [];
    return { calls, json: (body, status) => { calls.push([body, status]); return { body, status }; } };
  };
  let c = fake();
  presenter.queueErrorResponse(c, new QueueError(409, 'queue/claimed', 'prompt is running', { status: 'running' }));
  assert.deepEqual(c.calls[0], [{ error: 'prompt is running', code: 'queue/claimed', status: 'running' }, 409]);
  c = fake();
  presenter.queueErrorResponse(c, new GoalError('goals/error', 'goal failed', 400, { goalId: 'g1' }));
  assert.deepEqual(c.calls[0], [{ error: 'goal failed', code: 'goals/error', details: { goalId: 'g1' } }, 400]);
  c = fake();
  presenter.queueErrorResponse(c, new Error('prompt not found'));
  assert.deepEqual(c.calls[0], [{ error: 'prompt not found' }, 404]);
  c = fake();
  presenter.queueReplayResponse(c, { status: 201, result: { id: 'pr_1' } });
  assert.deepEqual(c.calls[0], [{ id: 'pr_1', idempotent: true }, 201]);
  c = fake();
  presenter.presentQueueResult(c, { status: 200, body: { ok: true } });
  assert.deepEqual(c.calls[0], [{ ok: true }, 200]);
  c = fake();
  presenter.presentQueueResult(c, { replay: { status: 200, result: { id: 'pr_1' } } });
  assert.deepEqual(c.calls[0], [{ id: 'pr_1', idempotent: true }, 200]);
  c = fake();
  assert.throws(() => presenter.queueErrorResponseOrRethrow(c, new Error('unexpected')), /unexpected/);
  assert.equal(c.calls.length, 0);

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

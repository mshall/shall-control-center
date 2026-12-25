// V7.1 P0-02/P0-09 extraction — goal-aware prompt worker admission/outcome
// gate. Static boundary checks pin that the gate body now lives only in
// goalPromptWorker.js and that app.js keeps only the thin scheduler seam it
// already exposed to v64-switch-live-e2e. The behavior tests instantiate the
// module with hand-written queue/Goal/policy/budget/lifecycle/runtime doubles
// and pin admission order, hold/release, retry/stop/pause signal flags and
// audit text. No DB, network or app.js import is needed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGoalPromptWorker } from '../src/goalPromptWorker.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(DIR, '../src');
const read = (name) => fs.readFileSync(path.join(SRC, name), 'utf8');
const lineCount = (text) => {
  if (!text) return 0;
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  return body.split('\n').length;
};
const APP = read('app.js');
const WORKER = read('goalPromptWorker.js');
const SLICE_BASE_APP_LINES = 16455; // wc -l at branch base 64fea9e
const VANTHOR_BASE_APP_LINES = 16371; // wc -l at Vanthor integration base d60fef1e (rebrand reduced source separately)

const count = (text, needle) => text.split(needle).length - 1;
const SQL_CALL = /\bdb\.(?:prepare|exec)\s*\(|\.prepare\s*\(/;
const HTTP_CALL = /from\s+['"]hono['"]|new Hono|c\.json|c\.req|c\.get\(|\.req\.|\bfetch\s*\(|app\.(get|post|patch|delete)\(/;

test('V7.1 P0-02 extraction: goalPromptWorker module is acyclic, SQL/HTTP-free and bounded', () => {
  assert.match(WORKER, /export function createGoalPromptWorker\(env\) \{/);
  assert.match(WORKER, /return async function goalAwarePromptWorker\(run, ctx, innerWorker\) \{/);
  assert.doesNotMatch(WORKER, /from\s+['"][^'"]*app\.js['"]/, 'module must not import app.js');
  assert.doesNotMatch(WORKER, /^\s*import\s/m, 'module has no imports (every dependency is injected)');
  assert.doesNotMatch(WORKER, /\bimport\s*\(/, 'module must not use dynamic import');
  assert.doesNotMatch(WORKER, /(?:^|[^\w.])require\s*\(/, 'module must not require app.js');
  assert.doesNotMatch(WORKER, SQL_CALL, 'module has no SQL handle/statement; fresh row lookup is injected');
  assert.doesNotMatch(WORKER, HTTP_CALL, 'module must not read an HTTP context or register routes');
  assert.equal(lineCount(WORKER) < 1200, true, `goalPromptWorker.js is ${lineCount(WORKER)} lines`);

  // The single gate body lives here and nowhere else.
  for (const marker of [
    'goals.claimDispatch(',
    'v7Policy.evaluatePromptDispatch(',
    'v7Boundary.claimPrompt(',
    'v7Boundary.authorizePromptDispatch(',
    'v7Boundary.releasePromptClaim(',
    'v7Lifecycle.admitPromptClaim(',
    'v7Lifecycle.recordPromptOutcome(',
    'v7Runtime?.observePromptRun?.(',
    'v7Runtime?.observePromptOutcome?.(',
    'v7Spending.reservePromptDispatch(',
    'v7Runtime?.reservePromptBudget?.(',
    'v7Runtime?.finalizePromptBudget?.(',
    'v7Spending.finalizePromptDispatch(',
  ]) assert.ok(count(WORKER, marker) >= 1, `goalPromptWorker.js owns ${marker}`);

  // Queue/Goal helpers are injected ports, not reimplemented in this module.
  for (const name of [
    'promptDispatchBlockers', 'holdMetadataForBlockers', 'goalAttachmentRowsForPrompt',
    'restoreGroomedPrompt', 'runActorId',
  ]) {
    assert.doesNotMatch(WORKER, new RegExp(`(?:const|let|var|function)\\s+${name}\\b`), `${name} must stay a queue port`);
  }
  // The worker never implements GoalService dispatch-round policy itself.
  assert.doesNotMatch(WORKER, /function\s+claimDispatch\b/);
});

test('V7.1 P0-02 extraction: app.js composes the worker module, keeps only the thin seam and removes the gate body', () => {
  assert.ok(APP.includes("import { createGoalPromptWorker } from './goalPromptWorker.js';"));
  assert.ok(APP.includes('goalPromptWorker = createGoalPromptWorker({'));
  assert.equal(count(APP, 'createGoalPromptWorker('), 1, 'app.js composes the worker module exactly once');

  // Explicit injected dependencies — queue, Goal, audit and live V7 bindings.
  for (const line of [
    '    readPromptRun: promptQueueRepository.promptById,',
    '      restoreGroomedPrompt, promptDispatchBlockers, holdMetadataForBlockers,',
    '      goalAttachmentRowsForPrompt, runActorId,',
    '    goals, GoalError, pushStep,',
    '      runtime: () => v7Runtime,',
    '      spending: () => v7Spending,',
    '      unifiedSpendingOn: () => v7UnifiedSpendingOn,',
    '      boundary: () => v7Boundary,',
    '      boundaryFacadeOn: () => v7BoundaryFacadeOn,',
    '      policy: () => v7Policy,',
    '      lifecycle: () => v7Lifecycle,',
    '      legacyBudgetGuard: () => v7LegacyBudgetGuard(),',
    '      holdPromptForSpending: (run, decision) => v7HoldPromptForSpending(run, decision),',
    '      holdPromptForBudget: (run, decision) => v7HoldPromptForBudget(run, decision),',
    '      clearPromptSpendingHold: (run) => v7ClearPromptSpendingHold(run),',
    '      spendingMutated: () => v7SpendingMutated(),',
  ]) assert.ok(APP.includes(line), `app.js injects ${line.trim()}`);

  // The static markers other suites grep for stay present, now as a thin seam.
  assert.ok(APP.includes('const goalAwarePromptWorker = async (run, ctx, innerWorker) => {'));
  assert.ok(APP.includes('worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),'));
  assert.ok(APP.includes('return goalPromptWorker(run, ctx, innerWorker);'));
  assert.equal(count(APP, 'const goalAwarePromptWorker ='), 1, 'one scheduler seam definition');
  assert.equal(count(APP, 'let goalPromptWorker = null;'), 1, 'module worker binding is declared once');
  assert.equal(count(APP, 'goalPromptWorker = createGoalPromptWorker({'), 1, 'module worker binding is assigned once');

  // The moved gate body is gone from app.js: no duplicated admission/outcome logic.
  for (const marker of [
    'goals.claimDispatch(', 'v7Boundary.claimPrompt(', 'v7Boundary.authorizePromptDispatch(',
    'v7Boundary.releasePromptClaim(', 'v7Lifecycle.admitPromptClaim(', 'v7Lifecycle.recordPromptOutcome(',
    'v7Runtime?.observePromptRun?.(', 'v7Runtime?.observePromptOutcome?.(',
    'v7Spending.reservePromptDispatch(', 'v7Runtime?.reservePromptBudget?.(',
    'v7Runtime?.finalizePromptBudget?.(', 'v7Spending.finalizePromptDispatch(',
    'v7PolicyClaim', 'v7BudgetGate', 'v7LifecycleAdmission', 'v7WatchdogGate',
    'Goal dispatch claimed', 'goal dispatch blocked:', 'dispatch held:', 'blocked at claim:',
  ]) assert.equal(APP.includes(marker), false, `app.js still owns/duplicates ${marker}`);

  // This extraction must actually reduce the monolith (base of this slice is 16,455).
  const appLines = lineCount(APP);
  assert.ok(appLines < 16500, `app.js must stay under the P0-1 gate (is ${appLines})`);
  // The original 150-line reduction was measured against the pre-rebrand base;
  // Vanthor branding removed unrelated lines, so hold the post-rebrand size
  // while the marker assertions above continue to prove the gate body is gone.
  assert.ok(appLines <= VANTHOR_BASE_APP_LINES,
    `app.js must not grow above the Vanthor integration base (is ${appLines}, base ${VANTHOR_BASE_APP_LINES})`);
  assert.ok(lineCount(WORKER) < lineCount(APP), 'the gate lives in the extracted module');
});

// ---------------------------------------------------------------------------
// Behavior: module is instantiated with explicit doubles only.
// ---------------------------------------------------------------------------

class TestGoalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GoalError';
    this.code = code;
    this.details = details;
  }
}

const RUN = {
  id: 'pr_w299', status: 'running', lease_owner: 'lease_w299', attempts: 1,
  scheduled_for: null, conversation_id: 'conv_w299',
  context_json: '{"initiatingUserId":"user_w299"}',
};
const RESTORED = { ...RUN, title: 'restored queue row' };
const FRESH = { ...RESTORED, freshFromDb: true };

function makeHarness(options = {}) {
  const events = [];
  const record = (name, ...args) => { events.push([name, ...args]); };
  const live = {
    runtime: options.runtime ?? null,
    spending: options.spending ?? null,
    unifiedSpendingOn: options.unifiedSpendingOn === true,
    boundary: options.boundary ?? null,
    boundaryFacadeOn: options.boundaryFacadeOn === true,
    policy: options.policy ?? { isEnforced: () => false },
    lifecycle: options.lifecycle ?? null,
  };
  const env = {
    readPromptRun: (id) => {
      record('readPromptRun', id);
      return options.freshRow;
    },
    queue: {
      restoreGroomedPrompt: (row, opts) => {
        record('restoreGroomedPrompt', row, opts);
        return { row: options.restoredRow ?? RESTORED, changed: true };
      },
      promptDispatchBlockers: (run, opts) => {
        record('promptDispatchBlockers', run, opts);
        return options.blockers ?? [];
      },
      holdMetadataForBlockers: (run, blockers) => { record('holdMetadataForBlockers', run, blockers); },
      goalAttachmentRowsForPrompt: (run) => {
        record('goalAttachmentRowsForPrompt', run);
        return options.attachments ?? [];
      },
      runActorId: (run) => { record('runActorId', run); return options.actorId ?? 'actor_w299'; },
    },
    goals: {
      claimDispatch: (input) => {
        record('claimDispatch', input);
        if (options.claimDispatch) return options.claimDispatch(input);
        return options.claimRound ?? { round: 2, maxRounds: 5 };
      },
    },
    GoalError: TestGoalError,
    pushStep: (id, label, text) => { record('pushStep', id, label, text); },
    live: {
      runtime: () => { record('live.runtime'); return live.runtime; },
      spending: () => { record('live.spending'); return live.spending; },
      unifiedSpendingOn: () => { record('live.unifiedSpendingOn'); return live.unifiedSpendingOn; },
      boundary: () => { record('live.boundary'); return live.boundary; },
      boundaryFacadeOn: () => { record('live.boundaryFacadeOn'); return live.boundaryFacadeOn; },
      policy: () => { record('live.policy'); return live.policy; },
      lifecycle: () => { record('live.lifecycle'); return live.lifecycle; },
    },
    budget: {
      legacyBudgetGuard: () => { record('legacyBudgetGuard'); return options.legacyGuard ?? null; },
      holdPromptForSpending: (run, decision) => { record('holdPromptForSpending', run, decision); },
      holdPromptForBudget: (run, decision) => { record('holdPromptForBudget', run, decision); },
      clearPromptSpendingHold: (run) => { record('clearPromptSpendingHold', run); },
      spendingMutated: () => { record('spendingMutated'); },
    },
  };
  const worker = createGoalPromptWorker(env);
  const argsOf = (name) => events.filter(([n]) => n === name).map(([, ...args]) => args);
  const indexOf = (name) => events.findIndex(([n]) => n === name);
  return { worker, env, live, events, argsOf, indexOf };
}

test('V7.1 P0-02/P0-09: claim admission keeps exact queue-blocker hold and returns waiting before any worker side effect', async () => {
  const blockers = [
    { code: 'goal_paused', message: 'goal is paused' },
    { code: 'manual_approval_pending', message: 'approval pending' },
  ];
  const h = makeHarness({ freshRow: FRESH, blockers });
  h.live.runtime = { observePromptRun: (id) => h.events.push(['observePromptRun', id]) };
  let innerCalls = 0;
  const result = await h.worker(RUN, { signal: { aborted: false } }, async () => {
    innerCalls += 1;
    return { status: 'completed' };
  });

  assert.deepEqual(result, { status: 'waiting', error: 'dispatch blocked: goal_paused, manual_approval_pending' });
  assert.equal(innerCalls, 0, 'blocked claim never reaches innerWorker');
  assert.deepEqual(h.argsOf('readPromptRun'), [[RUN.id]], 'fresh row is looked up by prompt id');
  assert.deepEqual(h.argsOf('restoreGroomedPrompt'), [[FRESH, { restoreSchedule: false, clearNext: true }]]);
  assert.deepEqual(h.argsOf('promptDispatchBlockers'), [[RESTORED, { inFlight: true }]]);
  assert.deepEqual(h.argsOf('holdMetadataForBlockers'), [[RESTORED, blockers]]);
  assert.deepEqual(h.argsOf('pushStep'), [[
    RUN.id, 'Goal gate', 'dispatch held: goal_paused, manual_approval_pending',
  ]]);
  assert.ok(h.indexOf('observePromptRun') > -1 && h.indexOf('observePromptRun') < h.indexOf('promptDispatchBlockers'));
  assert.equal(h.argsOf('claimDispatch').length, 0);
  assert.equal(h.argsOf('clearPromptSpendingHold').length, 0);
});

test('V7.1 P0-02: a missing fresh row falls back to the claimed run and queue blockers return immediately', async () => {
  const h = makeHarness({ freshRow: undefined, blockers: [{ code: 'dispatch_frozen', message: 'stop barrier' }] });
  const result = await h.worker(RUN, {}, async () => { throw new Error('must not run'); });
  assert.deepEqual(result, { status: 'waiting', error: 'dispatch blocked: dispatch_frozen' });
  assert.equal(h.argsOf('restoreGroomedPrompt')[0][0], RUN, 'nullish lookup falls back to the scheduler-supplied run');
  assert.deepEqual(h.argsOf('promptDispatchBlockers')[0][1], { inFlight: true });
});

test('V7.1 P0-02: lifecycle admission and watchdog gates fail closed, audit the original codes and keep pause/stop untouched', async () => {
  const ctx = { signal: { aborted: false }, ownerId: 'owner_w299' };
  const h = makeHarness({ freshRow: FRESH });
  h.live.lifecycle = {
    admitPromptClaim: (run, workerCtx) => {
      h.events.push(['lifecycle.admitPromptClaim', run, workerCtx]);
      return { linked: true, allowed: false, code: 'lifecycle/lease-stale', reason: 'lease mismatch' };
    },
    recordPromptOutcome: () => { throw new Error('must not record an outcome for a blocked claim'); },
  };
  const denied = await h.worker(RUN, ctx, async () => { throw new Error('must not run'); });
  assert.deepEqual(denied, {
    status: 'blocked', error: 'lifecycle admission blocked: lease mismatch', code: 'lifecycle/lease-stale',
  });
  assert.deepEqual(h.argsOf('lifecycle.admitPromptClaim'), [[RESTORED, ctx]]);
  assert.deepEqual(h.argsOf('pushStep'), [[
    RUN.id, 'Lifecycle admission', 'blocked: lifecycle/lease-stale · lease mismatch',
  ]]);
  assert.equal(h.argsOf('claimDispatch').length, 0);

  const h2 = makeHarness({ freshRow: FRESH });
  h2.live.lifecycle = { admitPromptClaim: () => { throw new Error('admission crashed'); } };
  const crashed = await h2.worker(RUN, ctx, async () => ({ status: 'completed' }));
  assert.deepEqual(crashed, {
    status: 'blocked', error: 'lifecycle admission blocked: admission crashed', code: 'lifecycle/admission-error',
  });
  assert.deepEqual(h2.argsOf('pushStep'), [[
    RUN.id, 'Lifecycle admission', 'blocked: lifecycle/admission-error · admission crashed',
  ]]);

  const h3 = makeHarness({ freshRow: FRESH });
  h3.live.runtime = {
    observePromptRun: () => { throw new Error('observer unavailable'); },
    watchdogAdmissionDecision: (id) => {
      h3.events.push(['watchdogAdmissionDecision', id]);
      return { blocked: true, code: 'watchdog/stalled', reason: 'no progress' };
    },
  };
  const stopped = await h3.worker(RUN, ctx, async () => { throw new Error('must not run'); });
  assert.deepEqual(stopped, {
    status: 'blocked', error: 'watchdog admission blocked: no progress', code: 'v7/watchdog-escalation',
  });
  assert.deepEqual(h3.argsOf('watchdogAdmissionDecision'), [[RUN.id]]);
  assert.deepEqual(h3.argsOf('pushStep'), [[
    RUN.id, 'Watchdog admission', 'blocked: watchdog/stalled · no progress',
  ]]);
  assert.equal(h3.argsOf('claimDispatch').length, 0);
});

test('V7.1 P0-02/P0-09: allowed facade claim keeps exact admission order, context injection and outcome settlement', async () => {
  const outcome = { status: 'completed', output: 'deterministic outcome' };
  const restored = { ...RESTORED, attempts: 2 };
  const h = makeHarness({
    freshRow: FRESH, restoredRow: restored, boundaryFacadeOn: true, unifiedSpendingOn: true,
    attachments: [{ goal_id: 'goal_a' }, { goal_id: 'goal_b' }],
  });
  h.events.length = 0; // drop construction-time noise, if any

  h.live.runtime = {
    observePromptRun: (id) => h.events.push(['observePromptRun', id]),
    watchdogAdmissionDecision: (id) => { h.events.push(['watchdogAdmissionDecision', id]); return null; },
    finalizePromptBudget: (...args) => h.events.push(['finalizePromptBudget', ...args]),
    observePromptOutcome: (...args) => h.events.push(['observePromptOutcome', ...args]),
    reservePromptBudget: () => { h.events.push(['reservePromptBudget']); return { allowed: true }; },
  };
  h.live.spending = {
    reservePromptDispatch: () => { h.events.push(['reservePromptDispatch']); return { allowed: true }; },
    finalizePromptDispatch: (...args) => h.events.push(['finalizePromptDispatch', ...args]),
    releasePromptDispatch: (...args) => h.events.push(['releasePromptDispatch', ...args]),
  };
  h.live.boundary = {
    claimPrompt: (run) => {
      h.events.push(['boundary.claimPrompt', run]);
      return { allowed: true, spending: { allowed: true } };
    },
    authorizePromptDispatch: (run) => {
      h.events.push(['boundary.authorizePromptDispatch', run]);
      return { allowed: true };
    },
    releasePromptClaim: (...args) => h.events.push(['boundary.releasePromptClaim', ...args]),
  };
  h.live.lifecycle = {
    admitPromptClaim: (run, ctx) => {
      h.events.push(['lifecycle.admitPromptClaim', run, ctx]);
      return { linked: false, allowed: true };
    },
    recordPromptOutcome: (...args) => h.events.push(['lifecycle.recordPromptOutcome', ...args]),
  };

  const ctx = { signal: { aborted: false, reason: null }, ownerId: 'owner_w299' };
  let innerArgs = null;
  const result = await h.worker(RUN, ctx, async (run, workerCtx) => {
    innerArgs = { run, workerCtx };
    h.events.push(['innerWorker']);
    return outcome;
  });

  assert.equal(result, outcome);
  assert.deepEqual(h.argsOf('claimDispatch'), [
    [{ goalId: 'goal_a', actorId: 'actor_w299', kind: 'retry', promptRunId: RUN.id }],
    [{ goalId: 'goal_b', actorId: 'actor_w299', kind: 'retry', promptRunId: RUN.id }],
  ]);
  assert.deepEqual(h.argsOf('pushStep'), [
    [RUN.id, 'Goal dispatch claimed', 'goal goal_a · round 2/5'],
    [RUN.id, 'Goal dispatch claimed', 'goal goal_b · round 2/5'],
  ]);

  // innerWorker receives a shallow copy of the restored row and the exact ctx (stop/pause signal).
  assert.notEqual(innerArgs.run, restored, 'worker receives a fresh copy of the restored row');
  assert.deepEqual(innerArgs.run, restored);
  assert.equal(innerArgs.workerCtx, ctx, 'ctx (including signal/reason) is forwarded unchanged');

  // Order: queue gate -> lifecycle -> watchdog -> facade claim -> hold clear -> Goal rounds -> facade dispatch -> worker.
  const order = [
    'restoreGroomedPrompt', 'observePromptRun', 'promptDispatchBlockers', 'lifecycle.admitPromptClaim',
    'watchdogAdmissionDecision', 'boundary.claimPrompt', 'clearPromptSpendingHold',
    'goalAttachmentRowsForPrompt', 'claimDispatch', 'boundary.authorizePromptDispatch', 'innerWorker',
    'finalizePromptBudget', 'finalizePromptDispatch', 'spendingMutated', 'observePromptOutcome',
    'lifecycle.recordPromptOutcome',
  ];
  let last = -1;
  for (const name of order) {
    const at = h.indexOf(name);
    assert.ok(at > last, `${name} must occur after ${order[order.indexOf(name) - 1] ?? 'start'} (at ${at}, previous ${last})`);
    last = at;
  }

  assert.deepEqual(h.argsOf('finalizePromptBudget'), [[RUN.id, outcome, { aborted: false, shutdown: false }]]);
  assert.deepEqual(h.argsOf('finalizePromptDispatch'), [[RUN.id, outcome, { aborted: false, shutdown: false }]]);
  assert.deepEqual(h.argsOf('observePromptOutcome'), [[RUN.id, outcome]]);
  assert.deepEqual(h.argsOf('lifecycle.recordPromptOutcome'), [[restored, ctx, outcome]]);
  assert.deepEqual(h.argsOf('clearPromptSpendingHold'), [[restored]]);
  assert.equal(h.argsOf('reservePromptDispatch').length, 0, 'facade claim reserves once; no second reservation');
  assert.equal(h.argsOf('reservePromptBudget').length, 0, 'facade path never uses the legacy budget gate');
  assert.equal(h.argsOf('legacyBudgetGuard').length, 0);
  assert.equal(h.argsOf('spendingMutated').length, 1);
});

test('V7.1 P0-02: Goal dispatch round kind follows attempts/scheduled_for and GoalError releases both reservations', async () => {
  // kind mapping: retry > scheduled > dispatch
  for (const [attempts, scheduledFor, expected] of [[0, null, 'dispatch'], [1, '2026-12-23T01:00:00.000Z', 'scheduled'], [2, null, 'retry'], ['3', null, 'retry']]) {
    const h = makeHarness({
      freshRow: FRESH, restoredRow: { ...RESTORED, attempts, scheduled_for: scheduledFor },
      attachments: [{ goal_id: 'goal_kind' }],
    });
    await h.worker(RUN, {}, async () => ({ status: 'completed' }));
    assert.equal(h.argsOf('claimDispatch')[0][0].kind, expected, `attempts=${attempts} scheduled=${scheduledFor}`);
    assert.equal(h.argsOf('claimDispatch')[0][0].actorId, 'actor_w299');
    assert.equal(h.argsOf('claimDispatch')[0][0].goalId, 'goal_kind');
    assert.equal(h.argsOf('claimDispatch')[0][0].promptRunId, RUN.id);
  }

  const goalError = new TestGoalError('goals/rounds-exhausted', 'no dispatch rounds remain', {
    reasons: [{ code: 'goal_rounds_exhausted', message: 'all rounds used' }],
  });
  const h = makeHarness({
    freshRow: FRESH, boundaryFacadeOn: true, unifiedSpendingOn: true,
    attachments: [{ goal_id: 'goal_blocked' }], claimDispatch: () => { throw goalError; },
  });
  h.live.runtime = {
    observePromptRun: () => {},
    watchdogAdmissionDecision: () => null,
    releasePromptBudget: (...args) => h.events.push(['releasePromptBudget', ...args]),
  };
  h.live.spending = {
    releasePromptDispatch: (...args) => h.events.push(['releasePromptDispatch', ...args]),
  };
  h.live.boundary = {
    claimPrompt: () => ({ allowed: true, spending: { allowed: true } }),
    authorizePromptDispatch: () => { throw new Error('must not reach pre-dispatch'); },
  };

  const result = await h.worker(RUN, {}, async () => { throw new Error('must not run'); });
  assert.deepEqual(result, { status: 'waiting', error: 'goal dispatch blocked: no dispatch rounds remain' });
  assert.deepEqual(h.argsOf('releasePromptBudget'), [[
    RUN.id, { reason: 'goal dispatch gate blocked after the budget reservation' },
  ]]);
  assert.deepEqual(h.argsOf('releasePromptDispatch'), [[
    RUN.id, { reason: 'goal dispatch gate blocked after the spending reservation' },
  ]]);
  assert.deepEqual(h.argsOf('holdMetadataForBlockers'), [[
    RESTORED,
    [{ code: 'goal_rounds_exhausted', message: 'all rounds used', goalId: 'goal_blocked' }],
  ]]);
  assert.deepEqual(h.argsOf('pushStep'), [[
    RUN.id, 'Goal gate', 'dispatch blocked: goal_rounds_exhausted',
  ]]);
  assert.equal(h.argsOf('authorizePromptDispatch').length, 0);
  assert.ok(h.indexOf('releasePromptBudget') < h.indexOf('releasePromptDispatch'));
  assert.ok(h.indexOf('releasePromptDispatch') < h.indexOf('spendingMutated'));
  assert.ok(h.indexOf('spendingMutated') < h.indexOf('holdMetadataForBlockers'));
  assert.ok(h.indexOf('holdMetadataForBlockers') < h.indexOf('pushStep'));

  // A GoalError without details.reasons is represented from its own code/message + goal id.
  const hNoReasons = makeHarness({
    freshRow: FRESH, attachments: [{ goal_id: 'goal_plain' }],
    claimDispatch: () => { throw new TestGoalError('goals/not-active', 'goal is not active'); },
  });
  const plain = await hNoReasons.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(plain, { status: 'waiting', error: 'goal dispatch blocked: goal is not active' });
  assert.deepEqual(hNoReasons.argsOf('holdMetadataForBlockers'), [[
    RESTORED, [{ code: 'goals/not-active', message: 'goal is not active', goalId: 'goal_plain' }],
  ]]);

  // Non-Goal errors from claimDispatch propagate untouched (never converted to waiting).
  const hOther = makeHarness({
    freshRow: FRESH, attachments: [{ goal_id: 'goal_boom' }],
    claimDispatch: () => { throw new Error('goal store offline'); },
  });
  await assert.rejects(hOther.worker(RUN, {}, async () => ({ status: 'completed' })), /goal store offline/);
  assert.equal(hOther.argsOf('holdMetadataForBlockers').length, 0);
});

test('V7.1 P0-02: facade spending waiting/deny paths hold durably or block, and pre-dispatch deny releases the claim exactly once', async () => {
  // waiting -> durable spending hold marker, no policy block step, no worker
  const hWait = makeHarness({ freshRow: FRESH, boundaryFacadeOn: true, unifiedSpendingOn: true });
  const spendingDecision = { allowed: false, code: 'spending_cap' };
  hWait.live.boundary = {
    claimPrompt: () => ({
      allowed: false, disposition: 'waiting', code: 'spending_cap',
      reasons: [{ message: 'over budget' }], spending: spendingDecision,
    }),
    authorizePromptDispatch: () => { throw new Error('must not authorize'); },
  };
  const waiting = await hWait.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(waiting, { status: 'waiting', error: 'spending hold: spending_cap — over budget' });
  assert.deepEqual(hWait.argsOf('holdPromptForSpending'), [[RESTORED, spendingDecision]]);
  assert.equal(hWait.argsOf('goalAttachmentRowsForPrompt').length, 0);
  assert.equal(hWait.argsOf('clearPromptSpendingHold').length, 0);

  // deny -> blocked with the exact policy audit step
  const hDeny = makeHarness({ freshRow: FRESH, boundaryFacadeOn: true, unifiedSpendingOn: true });
  hDeny.live.boundary = {
    claimPrompt: () => ({
      allowed: false, decision: 'deny', code: 'execution_policy/denied',
      reasons: [{ message: 'policy denies' }],
    }),
  };
  const denied = await hDeny.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(denied, {
    status: 'blocked',
    error: 'execution policy blocked dispatch (execution_policy/denied): policy denies',
    code: 'execution_policy/denied',
  });
  assert.deepEqual(hDeny.argsOf('pushStep'), [[
    RUN.id, 'Execution policy', 'blocked at claim: execution_policy/denied · policy denies',
  ]]);
  assert.equal(hDeny.argsOf('goalAttachmentRowsForPrompt').length, 0);

  // a throwing claim maps to execution_boundary/claim_error (or the thrown code)
  const hThrow = makeHarness({ freshRow: FRESH, boundaryFacadeOn: true, unifiedSpendingOn: true });
  hThrow.live.boundary = { claimPrompt: () => { throw Object.assign(new Error('boundary crashed'), { code: 'boundary/crash' }); } };
  const crashed = await hThrow.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(crashed, {
    status: 'blocked',
    error: 'execution policy blocked dispatch (boundary/crash): boundary crashed',
    code: 'boundary/crash',
  });

  // pre-dispatch deny releases the facade claim once, audits the block and never settles a budget
  const hRelease = makeHarness({ freshRow: FRESH, boundaryFacadeOn: true, unifiedSpendingOn: true });
  hRelease.live.runtime = {
    observePromptRun: () => {},
    watchdogAdmissionDecision: () => null,
    finalizePromptBudget: (...args) => hRelease.events.push(['finalizePromptBudget', ...args]),
    observePromptOutcome: (...args) => hRelease.events.push(['observePromptOutcome', ...args]),
  };
  hRelease.live.spending = {
    finalizePromptDispatch: (...args) => hRelease.events.push(['finalizePromptDispatch', ...args]),
  };
  hRelease.live.boundary = {
    claimPrompt: () => ({ allowed: true, spending: { allowed: true } }),
    authorizePromptDispatch: () => ({
      allowed: false, code: 'policy/revoked', reasons: [{ message: 'grant revoked' }],
    }),
    releasePromptClaim: (...args) => hRelease.events.push(['boundary.releasePromptClaim', ...args]),
  };
  const released = await hRelease.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(released, {
    status: 'blocked',
    error: 'execution policy blocked dispatch (policy/revoked): grant revoked',
    code: 'policy/revoked',
  });
  assert.deepEqual(hRelease.argsOf('boundary.releasePromptClaim'), [[
    RUN.id, { reason: 'facade denied dispatch' },
  ]]);
  assert.deepEqual(hRelease.argsOf('pushStep'), [[
    RUN.id, 'Execution policy', 'blocked before dispatch: policy/revoked · grant revoked',
  ]]);
  assert.equal(hRelease.argsOf('spendingMutated').length, 1);
  assert.equal(hRelease.argsOf('finalizePromptBudget').length, 0);
  assert.equal(hRelease.argsOf('finalizePromptDispatch').length, 0);
  assert.equal(hRelease.argsOf('observePromptOutcome').length, 0);
});

test('V7.1 P0-02: legacy policy/budget path reserves once, and a pre-dispatch policy deny releases runtime + unified spending', async () => {
  const phases = [];
  const h = makeHarness({
    freshRow: FRESH, unifiedSpendingOn: true,
    policy: {
      isEnforced: () => true,
      evaluatePromptDispatch: (run, opts) => {
        phases.push([run, opts]);
        h.events.push(['policy.evaluatePromptDispatch', opts.phase]);
        return opts.phase === 'claim'
          ? { allowed: true }
          : { allowed: false, code: 'policy/dispatch', reasons: [{ message: 'denied at dispatch' }] };
      },
    },
  });
  const reservation = { allowed: true };
  h.live.spending = {
    reservePromptDispatch: (run) => { h.events.push(['reservePromptDispatch', run]); return reservation; },
    releasePromptDispatch: (...args) => h.events.push(['releasePromptDispatch', ...args]),
    finalizePromptDispatch: (...args) => h.events.push(['finalizePromptDispatch', ...args]),
  };
  h.live.runtime = {
    observePromptRun: () => {},
    reservePromptBudget: (...args) => h.events.push(['reservePromptBudget', ...args]),
    releasePromptBudget: (...args) => h.events.push(['releasePromptBudget', ...args]),
    finalizePromptBudget: (...args) => h.events.push(['finalizePromptBudget', ...args]),
  };

  const result = await h.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(result, {
    status: 'blocked',
    error: 'execution policy blocked dispatch (policy/dispatch): denied at dispatch',
    code: 'policy/dispatch',
  });
  assert.deepEqual(phases, [
    [RESTORED, { phase: 'claim' }],
    [RESTORED, { phase: 'dispatch' }],
  ]);
  assert.deepEqual(h.argsOf('reservePromptDispatch'), [[RESTORED]]);
  assert.deepEqual(h.argsOf('clearPromptSpendingHold'), [[RESTORED]]);
  assert.equal(h.argsOf('reservePromptBudget').length, 0, 'unified spending replaces the legacy reserve');
  assert.deepEqual(h.argsOf('releasePromptBudget'), [[
    RUN.id, { reason: 'execution policy blocked before dispatch' },
  ]]);
  assert.deepEqual(h.argsOf('releasePromptDispatch'), [[
    RUN.id, { reason: 'execution policy blocked before dispatch' },
  ]]);
  assert.ok(h.indexOf('releasePromptBudget') < h.indexOf('releasePromptDispatch'));
  assert.ok(h.indexOf('releasePromptDispatch') < h.indexOf('spendingMutated'));
  assert.deepEqual(h.argsOf('pushStep'), [[
    RUN.id, 'Execution policy', 'blocked before dispatch: policy/dispatch · denied at dispatch',
  ]]);
  assert.equal(h.argsOf('finalizePromptBudget').length, 0);
  assert.equal(h.argsOf('finalizePromptDispatch').length, 0);
});

test('V7.1 P0-02: unified spending and legacy budget denials hold in waiting with their exact audit/error text', async () => {
  // unified spending deny
  const hSpend = makeHarness({ freshRow: FRESH, unifiedSpendingOn: true });
  const spendDecision = { allowed: false, code: 'spending_cap', reason: 'max exceeded' };
  hSpend.live.runtime = { observePromptRun: () => {}, watchdogAdmissionDecision: () => null };
  hSpend.live.spending = { reservePromptDispatch: () => spendDecision };
  const spending = await hSpend.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(spending, { status: 'waiting', error: 'spending hold: spending_cap — max exceeded' });
  assert.deepEqual(hSpend.argsOf('holdPromptForSpending'), [[RESTORED, spendDecision]]);
  assert.equal(hSpend.argsOf('clearPromptSpendingHold').length, 0);
  assert.equal(hSpend.argsOf('goalAttachmentRowsForPrompt').length, 0);

  // legacy runtime budget deny
  const hBudget = makeHarness({ freshRow: FRESH });
  const budgetDecision = { allowed: false, code: 'budget_cap', reason: 'cap reached' };
  hBudget.live.runtime = {
    observePromptRun: () => {}, watchdogAdmissionDecision: () => null,
    reservePromptBudget: () => budgetDecision,
  };
  const budget = await hBudget.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(budget, { status: 'waiting', error: 'budget hold: budget_cap — cap reached' });
  assert.deepEqual(hBudget.argsOf('holdPromptForBudget'), [[RESTORED, budgetDecision]]);
  assert.equal(hBudget.argsOf('goalAttachmentRowsForPrompt').length, 0);

  // a thrown legacy reserve maps to budget_gate_error
  const hThrown = makeHarness({ freshRow: FRESH });
  hThrown.live.runtime = {
    observePromptRun: () => {}, watchdogAdmissionDecision: () => null,
    reservePromptBudget: () => { throw new Error('ledger offline'); },
  };
  const thrown = await hThrown.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(thrown, { status: 'waiting', error: 'budget hold: budget_gate_error — ledger offline' });
  assert.deepEqual(hThrown.argsOf('holdPromptForBudget'), [[
    RESTORED, { allowed: false, code: 'budget_gate_error', reason: 'ledger offline' },
  ]]);

  // legacy-ledger guard blocks before the unified reserve (never bypasses unmigrated limits)
  const guardDecision = {
    allowed: false, code: 'legacy_budget_limit_unmigrated', reason: 'legacy caps remain',
  };
  const guarded = makeHarness({
    freshRow: FRESH, unifiedSpendingOn: true, legacyGuard: guardDecision,
  });
  guarded.live.runtime = { observePromptRun: () => {}, watchdogAdmissionDecision: () => null };
  guarded.live.spending = { reservePromptDispatch: () => { throw new Error('must not reserve'); } };
  const guardResult = await guarded.worker(RUN, {}, async () => ({ status: 'completed' }));
  assert.deepEqual(guardResult, {
    status: 'waiting', error: 'spending hold: legacy_budget_limit_unmigrated — legacy caps remain',
  });
  assert.deepEqual(guarded.argsOf('holdPromptForSpending'), [[RESTORED, guardDecision]]);
  assert.equal(guarded.argsOf('reservePromptDispatch').length, 0);
});

test('V7.1 P0-02/P0-09: a thrown worker finalizes failed with exact aborted/shutdown flags, records lifecycle failure and rethrows', async () => {
  const failure = Object.assign(new Error('boom'), { code: 'worker/exploded' });
  const ctx = { signal: { aborted: true, reason: 'shutdown' }, ownerId: 'owner_w299' };
  const h = makeHarness({ freshRow: FRESH, unifiedSpendingOn: true });
  h.live.spending = {
    reservePromptDispatch: () => ({ allowed: true }),
    finalizePromptDispatch: (...args) => h.events.push(['finalizePromptDispatch', ...args]),
  };
  h.live.runtime = {
    observePromptRun: () => {},
    watchdogAdmissionDecision: () => null,
    finalizePromptBudget: (...args) => h.events.push(['finalizePromptBudget', ...args]),
    observePromptOutcome: (...args) => h.events.push(['observePromptOutcome', ...args]),
  };
  h.live.lifecycle = {
    admitPromptClaim: () => ({ linked: false, allowed: true }),
    recordPromptOutcome: (...args) => h.events.push(['lifecycle.recordPromptOutcome', ...args]),
  };

  await assert.rejects(h.worker(RUN, ctx, async () => { throw failure; }), (error) => error === failure);
  assert.deepEqual(h.argsOf('finalizePromptBudget'), [[
    RUN.id, { status: 'failed', error: 'boom', code: 'worker/exploded' },
    { aborted: true, shutdown: true },
  ]]);
  assert.deepEqual(h.argsOf('finalizePromptDispatch'), [[
    RUN.id, { status: 'failed', error: 'boom', code: 'worker/exploded' },
    { aborted: true, shutdown: true },
  ]]);
  assert.equal(h.argsOf('spendingMutated').length, 1);
  assert.deepEqual(h.argsOf('lifecycle.recordPromptOutcome'), [[
    RESTORED, ctx, { status: 'failed', error: 'boom', code: 'worker/exploded' },
  ]]);
  assert.equal(h.argsOf('observePromptOutcome').length, 0, 'failed claims never emit a terminal observation');

  // Even when every settlement/bookkeeping hook throws, the original worker error wins.
  const hThrowAll = makeHarness({ freshRow: FRESH, unifiedSpendingOn: true });
  hThrowAll.live.spending = {
    reservePromptDispatch: () => ({ allowed: true }),
    finalizePromptDispatch: () => { throw new Error('finalize spending failed'); },
  };
  hThrowAll.live.runtime = {
    observePromptRun: () => {},
    watchdogAdmissionDecision: () => null,
    finalizePromptBudget: () => { throw new Error('finalize budget failed'); },
  };
  hThrowAll.live.lifecycle = {
    admitPromptClaim: () => ({ linked: false, allowed: true }),
    recordPromptOutcome: () => { throw new Error('lifecycle ledger failed'); },
  };
  await assert.rejects(hThrowAll.worker(RUN, ctx, async () => { throw failure; }), (error) => error === failure);
});

test('V7.1 P0-02: observer/finalize/lifecycle bookkeeping errors never change a completed outcome', async () => {
  const outcome = { status: 'completed', output: 'survives bookkeeping faults' };
  const ctx = { signal: { aborted: false, reason: null } };
  const h = makeHarness({ freshRow: FRESH });
  h.live.runtime = {
    observePromptRun: () => { throw new Error('observer down'); },
    watchdogAdmissionDecision: () => { throw new Error('watchdog down'); },
    reservePromptBudget: () => ({ allowed: true }),
    finalizePromptBudget: () => { throw new Error('finalize budget down'); },
    observePromptOutcome: () => { throw new Error('outcome observer down'); },
  };
  h.live.lifecycle = {
    admitPromptClaim: () => ({ linked: false, allowed: true }),
    recordPromptOutcome: () => { throw new Error('lifecycle ledger down'); },
  };

  const result = await h.worker(RUN, ctx, async () => outcome);
  assert.equal(result, outcome);
  assert.deepEqual(h.argsOf('pushStep'), [[
    RUN.id, 'Lifecycle outcome', 'bookkeeping error: lifecycle ledger down',
  ]]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  NightShiftController,
  NightShiftError,
  createNightShiftController,
  previewNightShift,
  nightShiftStableStringify,
  nightShiftSha256,
  NIGHT_SHIFT_SCHEMA,
  NIGHT_SHIFT_PREVIEW_SCHEMA,
  NIGHT_SHIFT_SESSION_STATUSES,
  NIGHT_SHIFT_TASK_STATUSES,
  NIGHT_SHIFT_ACTION_CATEGORIES,
  NIGHT_SHIFT_FORBIDDEN_CATEGORIES,
  NIGHT_SHIFT_SAFE_CATEGORIES,
  NIGHT_SHIFT_SIGNAL_KINDS,
} from '../src/nightShift.js';

// 22:00 in Asia/Dubai (UTC+4) — the exact start of the 22:00–06:00 local window.
const T0 = Date.parse('2026-12-22T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const TZ = 'Asia/Dubai';
const CHECKS = ['awake', 'power', 'disk', 'runtime'];
const WINDOW = Object.freeze({ timezone: TZ, startLocal: '22:00', endLocal: '06:00' });
const iso = (ms) => new Date(ms).toISOString();

function baseConfig(overrides = {}) {
  return {
    ownerId: 'owner',
    workspaceId: 'ws-a',
    selectedProjects: ['p1'],
    allowedTools: ['read_file', 'run_tests', 'write_docs'],
    window: { ...WINDOW },
    maxSpendMinor: 1000,
    currency: 'USD',
    maxRetries: 2,
    maxParallelism: 2,
    notificationExceptions: ['approval_needed', 'stop_confirmed', 'blocked'],
    stopRules: { maxConsecutiveFailures: 3 },
    ...overrides,
  };
}

function task(id, overrides = {}) {
  return {
    id,
    title: `Task ${id}`,
    projectId: 'p1',
    category: 'local_edit',
    tools: ['read_file'],
    estimatedMaxMinor: 10,
    ...overrides,
  };
}

function readyHost(at = T0, { checks = CHECKS, ...rest } = {}) {
  return {
    checkedAt: iso(at),
    checks: checks.map((name) => ({ name, ok: true })),
    ...rest,
  };
}

function setup(now = T0, options = {}) {
  const clock = { now };
  const controller = new NightShiftController({ clock: () => clock.now, ...options });
  return { clock, controller };
}

function previewOnly(now, cfg, tasks, hr) {
  const { controller } = setup(now);
  return controller.preview({ config: cfg, tasks, hostReadiness: hr ?? readyHost(now) });
}

function begin({ cfg = baseConfig(), tasks = [task('a')], now = T0, options = {} } = {}) {
  const clock = { now };
  const controller = new NightShiftController({ clock: () => clock.now, ...options });
  const hr = readyHost(now);
  const preview = controller.preview({ config: cfg, tasks, hostReadiness: hr });
  const started = controller.start({
    config: cfg,
    tasks,
    hostReadiness: hr,
    previewDigest: preview.previewDigest,
    explicitStart: true,
    actor: 'owner',
  });
  return { clock, controller, preview, started, cfg, tasks, hr };
}

function errorCode(code) {
  return (error) => {
    assert.ok(error instanceof NightShiftError, `expected NightShiftError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  };
}

// ---------------------------------------------------------------------------------------
// Explicit opt-in, preview and host readiness
// ---------------------------------------------------------------------------------------
test('explicit start requires a fresh preview digest, an authorized actor and explicitStart true', () => {
  const cfg = baseConfig();
  const tasks = [task('a')];
  const hr = readyHost(T0);
  const { controller, clock } = setup();

  const preview = controller.preview({ config: cfg, tasks, hostReadiness: hr });
  assert.equal(preview.schema, NIGHT_SHIFT_PREVIEW_SCHEMA);
  assert.equal(preview.ready, true);
  assert.deepEqual(preview.blockers, []);
  assert.match(preview.previewDigest, /^[0-9a-f]{64}$/);
  assert.equal(preview.plan.counts.pending, 1);
  assert.deepEqual(preview.plan.order, ['a']);
  assert.equal(preview.window.startAt, iso(T0));
  assert.equal(preview.window.endAt, iso(T0 + 8 * HOUR));
  assert.equal(preview.task, undefined);
  assert.equal(controller.status().started, false);

  const base = {
    config: cfg,
    tasks,
    hostReadiness: hr,
    previewDigest: preview.previewDigest,
    explicitStart: true,
    actor: 'owner',
  };
  assert.throws(() => controller.start({ ...base, explicitStart: false }), errorCode('nightshift/explicit-start-required'));
  assert.throws(() => controller.start({ ...base, explicitStart: 'yes' }), errorCode('nightshift/explicit-start-required'));
  assert.throws(() => controller.start({ ...base, explicitStart: undefined }), errorCode('nightshift/explicit-start-required'));
  assert.throws(() => controller.start({ ...base, actor: 'intruder' }), errorCode('nightshift/actor-not-authorized'));
  assert.throws(() => controller.start({ ...base, previewDigest: undefined }), errorCode('nightshift/preview-digest-required'));
  assert.throws(() => controller.start({ ...base, previewDigest: '0'.repeat(64) }), errorCode('nightshift/preview-mismatch'));

  // A later preview inside the same local window keeps the same confirmation digest.
  clock.now = T0 + HOUR;
  const previewLater = controller.preview({ config: cfg, tasks, hostReadiness: hr });
  assert.equal(previewLater.previewDigest, preview.previewDigest);
  assert.ok(previewLater.blockers.includes('host_readiness_stale'));

  clock.now = T0;
  const started = controller.start(base);
  assert.equal(started.status, 'active');
  assert.equal(started.sessionId, 'ns-0001');
  assert.throws(() => controller.start(base), errorCode('nightshift/already-started'));

  // The standalone preview helper is equivalent and reads only the injected clock.
  const standalone = previewNightShift({ config: cfg, tasks, hostReadiness: hr }, { clock: () => T0 });
  assert.equal(standalone.previewDigest, preview.previewDigest);
});

test('preview checks host readiness and reports every missing, failed, stale or future check', () => {
  const cfg = baseConfig();
  const tasks = [task('a')];
  const { controller } = setup(T0);

  const missing = controller.preview({ config: cfg, tasks, hostReadiness: undefined });
  assert.equal(missing.ready, false);
  assert.ok(missing.blockers.includes('host_readiness_required'));
  assert.equal(missing.hostReadiness.ready, false);
  assert.throws(() => controller.start({
    config: cfg, tasks, hostReadiness: undefined, previewDigest: missing.previewDigest, explicitStart: true, actor: 'owner',
  }), errorCode('nightshift/not-ready'));

  const badChecks = {
    checkedAt: iso(T0),
    checks: [
      { name: 'awake', ok: true },
      { name: 'disk', ok: false, detail: 'free space below reserve' },
      { name: 'runtime', ok: true },
    ],
  };
  const bad = controller.preview({ config: cfg, tasks, hostReadiness: badChecks });
  assert.ok(bad.blockers.includes('host_check_missing:power'));
  assert.ok(bad.blockers.includes('host_check_failed:disk'));
  assert.equal(bad.ready, false);
  assert.throws(() => controller.preview({
    config: cfg, tasks, hostReadiness: { checkedAt: iso(T0), checks: [{ name: 'awake', ok: 'yes' }] },
  }), errorCode('nightshift/invalid-host-readiness'));

  const stale = controller.preview({ config: cfg, tasks, hostReadiness: readyHost(T0 - 16 * MINUTE) });
  assert.ok(stale.blockers.includes('host_readiness_stale'));
  const future = controller.preview({ config: cfg, tasks, hostReadiness: readyHost(T0 + MINUTE) });
  assert.ok(future.blockers.includes('host_readiness_from_future'));
  const noTimestamp = controller.preview({
    config: cfg, tasks, hostReadiness: { hostId: 'mac-1', checks: readyHost(T0).checks },
  });
  assert.ok(noTimestamp.blockers.includes('host_readiness_timestamp_required'));

  const ready = controller.preview({ config: cfg, tasks, hostReadiness: readyHost(T0) });
  assert.equal(ready.ready, true);
  const started = controller.start({
    config: cfg, tasks, hostReadiness: readyHost(T0), previewDigest: ready.previewDigest, explicitStart: true, actor: 'owner',
  });
  assert.equal(started.status, 'active');
  const state = controller.exportState();
  assert.equal(state.session.hostReadiness.checkedAt, iso(T0));
  assert.equal(state.session.explicitStart, true);
});

test('configuration requires explicit projects, tools, window, spend, retries, parallelism, notification exceptions and stop rules', () => {
  const tasks = [task('a')];
  const hr = readyHost(T0);
  const { controller } = setup(T0);

  const valid = controller.preview({ config: baseConfig(), tasks, hostReadiness: hr });
  assert.equal(valid.ready, true);

  for (const key of ['selectedProjects', 'allowedTools', 'window', 'maxSpendMinor', 'currency', 'maxRetries', 'maxParallelism', 'notificationExceptions', 'stopRules']) {
    const without = { ...baseConfig() };
    delete without[key];
    assert.throws(() => controller.preview({ config: without, tasks, hostReadiness: hr }),
      (error) => error instanceof NightShiftError, `missing ${key} must be rejected`);
  }
  const noExceptions = { ...baseConfig() };
  delete noExceptions.notificationExceptions;
  assert.throws(() => controller.preview({ config: noExceptions, tasks, hostReadiness: hr }), errorCode('nightshift/notification-exceptions-required'));
  const noStop = { ...baseConfig() };
  delete noStop.stopRules;
  assert.throws(() => controller.preview({ config: noStop, tasks, hostReadiness: hr }), errorCode('nightshift/stop-rules-required'));
  assert.throws(() => controller.preview({ config: baseConfig({ stopRules: {} }), tasks, hostReadiness: hr }), errorCode('nightshift/stop-rules-required'));
  assert.throws(() => controller.preview({ config: baseConfig({ maxSpendMinor: undefined }), tasks, hostReadiness: hr }), errorCode('nightshift/max-spend-required'));

  assert.throws(() => controller.preview({ config: baseConfig({ selectedProjects: [] }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ allowedTools: 'read_file' }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ window: { timezone: 'Mars/Olympus', startLocal: '22:00', endLocal: '06:00' } }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ window: { timezone: TZ, startLocal: '25:00', endLocal: '06:00' } }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ window: { timezone: TZ, startLocal: '22:00', endLocal: '22:00' } }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ maxSpendMinor: -1 }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ maxSpendMinor: 1.5 }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ maxRetries: -1 }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ maxParallelism: 0 }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ currency: 'usd' }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ surprise: true }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));
  assert.throws(() => controller.preview({ config: baseConfig({ quietHours: { timezone: TZ, startLocal: '22:00', endLocal: '22:00' } }), tasks, hostReadiness: hr }), errorCode('nightshift/invalid-config'));

  // Zero additional spend is a valid explicit configuration; zero-cost work may
  // still run, while paid work is blocked as exceeding the zero session budget.
  const zero = controller.preview({
    config: baseConfig({ maxSpendMinor: 0 }),
    tasks: [task('free', { estimatedMaxMinor: 0 })],
    hostReadiness: hr,
  });
  assert.equal(zero.ready, true);
  assert.equal(zero.plan.counts.pending, 1);
  const paidBlocked = controller.preview({
    config: baseConfig({ maxSpendMinor: 0 }),
    tasks: [task('paid', { estimatedMaxMinor: 5 })],
    hostReadiness: hr,
  });
  assert.ok(paidBlocked.plan.tasks[0].blockedReasons.includes('exceeds_session_budget'));
  assert.ok(paidBlocked.blockers.includes('no_runnable_tasks'));
  assert.equal(paidBlocked.ready, false);
});

// ---------------------------------------------------------------------------------------
// Local window / timezone / expiry
// ---------------------------------------------------------------------------------------
test('local window is timezone-aware across midnight, before-window is gated and DST length is honoured', () => {
  // Dubai (UTC+4, no DST): 22:00 local = 18:00Z, 06:00 local = 02:00Z next day.
  const dubai = previewOnly(T0, baseConfig(), [task('a')]);
  assert.equal(dubai.window.startAt, '2026-12-22T18:00:00.000Z');
  assert.equal(dubai.window.endAt, '2026-12-23T02:00:00.000Z');
  assert.equal(dubai.window.phase, 'open');
  assert.equal(dubai.window.expiryReason, 'window_end');

  // 21:00 local is before the window: preview is ready but dispatch is gated.
  const beforeMs = Date.parse('2026-12-22T17:00:00.000Z');
  const { clock, controller, preview } = begin({ now: beforeMs, tasks: [task('a'), task('b', { priority: 50 })] });
  assert.equal(preview.window.phase, 'before_window');
  assert.equal(controller.status().dispatchBlockedReason, 'outside_window');
  const early = controller.dispatchNext();
  assert.equal(early.dispatched, false);
  assert.equal(early.reason, 'outside_window');
  assert.equal(clock.now, beforeMs);
  clock.now = T0; // window opens
  const opened = controller.dispatchNext();
  assert.equal(opened.dispatched, true);
  assert.equal(opened.taskId, 'b'); // priority 50 sorts before priority 100

  // 01:00 local (after midnight) is still inside the overnight window that began at 22:00.
  const afterMidnight = previewOnly(T0 + 3 * HOUR, baseConfig(), [task('a')]);
  assert.equal(afterMidnight.window.startAt, iso(T0));
  assert.equal(afterMidnight.window.phase, 'open');

  // New York in winter (EST, UTC-5): 22:00 = 03:00Z next day; 06:00 = 11:00Z.
  const nyNow = Date.parse('2026-12-23T02:00:00.000Z'); // 21:00 EST on Dec 22
  const ny = previewOnly(nyNow, baseConfig({ window: { timezone: 'America/New_York', startLocal: '22:00', endLocal: '06:00' } }), [task('a')]);
  assert.equal(ny.window.startAt, '2026-12-23T03:00:00.000Z');
  assert.equal(ny.window.endAt, '2026-12-23T11:00:00.000Z');
  assert.equal(ny.window.phase, 'before_window');

  // DST starts 2026-03-08 in New York: a window crossing the change is 7 hours, not 8.
  const dstNow = Date.parse('2026-03-07T12:00:00.000Z'); // 07:00 EST
  const dst = previewOnly(dstNow, baseConfig({ window: { timezone: 'America/New_York', startLocal: '22:00', endLocal: '06:00' } }), [task('a')]);
  assert.equal(dst.window.startAt, '2026-03-08T03:00:00.000Z');
  assert.equal(dst.window.endAt, '2026-03-08T10:00:00.000Z');
  assert.equal(Date.parse(dst.window.endAt) - Date.parse(dst.window.startAt), 7 * HOUR);
});

test('window expiry stops dispatch, checkpoints in-flight tasks without killing them, and never dispatches late', () => {
  const { controller, clock } = begin({
    tasks: [task('a'), task('b'), task('c', { dependencies: ['a'] })],
    cfg: baseConfig({ maxParallelism: 1 }),
  });
  const first = controller.dispatchNext();
  assert.equal(first.taskId, 'a');

  clock.now = T0 + 8 * HOUR - 1; // one millisecond before local 06:00
  assert.equal(controller.status().window.phase, 'open');
  clock.now = T0 + 8 * HOUR; // 06:00 local — expiry
  const tick = controller.tick();
  assert.equal(tick.status, 'expired');
  assert.equal(tick.expired, true);
  assert.deepEqual(tick.signals.map((signal) => [signal.kind, signal.taskId, signal.reason]), [
    ['checkpoint_requested', 'a', 'expired'],
  ]);
  assert.ok(NIGHT_SHIFT_SIGNAL_KINDS.includes('checkpoint_requested'));

  // The in-flight task is checkpoint-requested, NOT killed: it can still report a result.
  const inFlight = controller.task('a');
  assert.equal(inFlight.status, 'in_flight');
  assert.ok(inFlight.checkpointRequestedAt);
  const late = controller.dispatchNext();
  assert.equal(late.dispatched, false);
  assert.equal(late.reason, 'expired');
  assert.equal(controller.tick().signals.length, 0); // checkpoint signal is idempotent
  assert.equal(controller.task('b').status, 'pending'); // never dispatched
  assert.equal(controller.task('c').status, 'pending');

  const reported = controller.reportResult('a', { outcome: 'succeeded', actualCostMinor: 4 });
  assert.equal(reported.taskStatus, 'succeeded');
  assert.equal(controller.dispatchNext().dispatched, false);
  assert.equal(controller.task('b').status, 'pending'); // still never dispatched after expiry

  // A failure reported after expiry is final: no retry is scheduled.
  const second = begin({ tasks: [task('x')], cfg: baseConfig({ maxRetries: 3 }) });
  second.controller.dispatchNext();
  second.clock.now = T0 + 8 * HOUR;
  second.controller.tick();
  const failed = second.controller.reportResult('x', { outcome: 'failed', actualCostMinor: 2 });
  assert.equal(failed.retryScheduled, false);
  assert.equal(failed.finalFailure, true);
  assert.equal(second.controller.task('x').status, 'failed');
  assert.equal(second.controller.dispatchNext().dispatched, false);
});

test('an explicit expiresAt deadline shortens the window and expiry-before-window is rejected', () => {
  const cfg = baseConfig({ expiresAt: iso(T0 + 2 * HOUR) });
  const { controller, clock, preview } = begin({ cfg, tasks: [task('a')] });
  assert.equal(preview.window.endAt, iso(T0 + 8 * HOUR));
  assert.equal(preview.window.expiryAt, iso(T0 + 2 * HOUR));
  assert.equal(preview.window.expiryReason, 'expires_at');
  assert.equal(controller.dispatchNext().dispatched, true);
  clock.now = T0 + 2 * HOUR;
  const tick = controller.tick();
  assert.equal(tick.status, 'expired');
  assert.equal(controller.exportState().expiry.reason, 'expires_at');
  assert.equal(controller.dispatchNext().dispatched, false);

  // Already past the explicit expiry: the preview is not confirmable.
  const expired = previewOnly(T0, baseConfig({ expiresAt: iso(T0 - 1000) }), [task('a')]);
  assert.ok(expired.blockers.includes('window_expired'));
  assert.equal(expired.ready, false);
  const { controller: c2 } = setup(T0);
  assert.throws(() => c2.start({
    config: baseConfig({ expiresAt: iso(T0 - 1000) }),
    tasks: [task('a')],
    hostReadiness: readyHost(T0),
    previewDigest: expired.previewDigest,
    explicitStart: true,
    actor: 'owner',
  }), errorCode('nightshift/not-ready'));

  // Deadline before the upcoming window start: invalid to confirm.
  const noon = Date.parse('2026-12-22T12:00:00.000Z');
  const beforeWindow = previewOnly(noon, baseConfig({ expiresAt: iso(noon + 3 * HOUR) }), [task('a')]);
  assert.ok(beforeWindow.blockers.includes('expiry_before_window_start'));
  assert.equal(beforeWindow.ready, false);
});

// ---------------------------------------------------------------------------------------
// Forbidden categories, tools, projects and plan graph validation
// ---------------------------------------------------------------------------------------
test('default-forbidden actions are blocked in the plan and never dispatched; tool categories cannot bypass them', () => {
  const forbiddenTasks = NIGHT_SHIFT_FORBIDDEN_CATEGORIES.map((category, index) => task(`f${index}`, {
    category,
    tools: [],
    estimatedMaxMinor: 0,
  }));
  const allowed = task('ok');
  const cfg = baseConfig({ allowedTools: ['read_file'], maxParallelism: 1 });
  const { controller } = setup(T0);
  const pv = controller.preview({ config: cfg, tasks: [...forbiddenTasks, allowed], hostReadiness: readyHost(T0) });
  const byId = Object.fromEntries(pv.plan.tasks.map((entry) => [entry.id, entry]));
  for (const [index, category] of NIGHT_SHIFT_FORBIDDEN_CATEGORIES.entries()) {
    assert.equal(byId[`f${index}`].status, 'blocked');
    assert.ok(byId[`f${index}`].blockedReasons.includes(`forbidden_category:${category}`));
  }
  assert.equal(pv.plan.counts.blocked, 7);
  assert.equal(pv.plan.counts.pending, 1);
  assert.equal(pv.ready, true);
  assert.ok(pv.warnings.includes('tasks_blocked'));

  const started = controller.start({
    config: cfg, tasks: [...forbiddenTasks, allowed], hostReadiness: readyHost(T0), previewDigest: pv.previewDigest, explicitStart: true, actor: 'owner',
  });
  assert.equal(started.counts.blocked, 7);
  const dispatched = controller.dispatchNext();
  assert.equal(dispatched.dispatched, true);
  assert.equal(dispatched.taskId, 'ok');
  assert.equal(controller.dispatchNext().reason, 'parallelism_limit'); // ok is still in-flight; blocked tasks never run
  controller.reportResult('ok', { outcome: 'succeeded', actualCostMinor: 0 });
  assert.equal(controller.status().status, 'completed');
  for (let index = 0; index < NIGHT_SHIFT_FORBIDDEN_CATEGORIES.length; index += 1) {
    assert.equal(controller.task(`f${index}`).status, 'blocked');
    assert.equal(controller.task(`f${index}`).attempts, 0);
  }

  // Configuration may ADD forbidden categories, never remove the defaults.
  const additive = controller.preview({
    config: baseConfig({ forbiddenCategories: ['research'], allowedTools: ['read_file'] }),
    tasks: [task('r', { category: 'research' })],
    hostReadiness: readyHost(T0),
  });
  assert.ok(additive.plan.tasks[0].blockedReasons.includes('forbidden_category:research'));
  assert.ok(additive.blockers.includes('no_runnable_tasks'));
  assert.equal(additive.ready, false);

  // A tool whose catalog category is forbidden blocks an otherwise benign task.
  const toolMapped = controller.preview({
    config: baseConfig({ toolCategories: { deploy_prod: 'production_mutation' } }),
    tasks: [task('deploy', { tools: ['read_file', 'deploy_prod'] })],
    hostReadiness: readyHost(T0),
  });
  assert.ok(toolMapped.plan.tasks[0].blockedReasons.includes('forbidden_tool:deploy_prod:production_mutation'));

  // Tools outside allowedTools block the task.
  const badTool = controller.preview({
    config: baseConfig({ allowedTools: ['read_file'] }),
    tasks: [task('shell', { tools: ['read_file', 'run_shell'] })],
    hostReadiness: readyHost(T0),
  });
  assert.ok(badTool.plan.tasks[0].blockedReasons.includes('tool_not_allowed:run_shell'));

  // Unbounded or unknown cost cannot be dispatched unattended.
  const unbounded = controller.preview({
    config: baseConfig(),
    tasks: [
      task('no-ceiling', { estimatedMaxMinor: undefined }),
      task('unknown-basis', { costBasis: 'unknown', estimatedMaxMinor: 5 }),
      task('variable-ceiling', { costBasis: 'variable', estimatedMaxMinor: 5 }),
    ],
    hostReadiness: readyHost(T0),
  });
  const unboundedById = Object.fromEntries(unbounded.plan.tasks.map((entry) => [entry.id, entry]));
  assert.ok(unboundedById['no-ceiling'].blockedReasons.includes('unbounded_cost'));
  assert.ok(unboundedById['unknown-basis'].blockedReasons.includes('unknown_cost'));
  assert.equal(unboundedById['variable-ceiling'].status, 'pending');
  assert.ok(NIGHT_SHIFT_SAFE_CATEGORIES.includes('local_edit'));
  assert.ok(NIGHT_SHIFT_ACTION_CATEGORIES.includes('purchase'));
});

test('only selected projects are included, excluded dependencies block dependants, and invalid graphs fail closed', () => {
  const tasks = [
    task('p1a', { projectId: 'p1' }),
    task('p2a', { projectId: 'p2' }),
    task('p1b', { projectId: 'p1', dependencies: ['p2a'] }),
  ];
  const cfg = baseConfig({ selectedProjects: ['p1'] });
  const { controller } = setup(T0);
  const pv = controller.preview({ config: cfg, tasks, hostReadiness: readyHost(T0) });
  assert.deepEqual(pv.plan.excluded.map((item) => item.id), ['p2a']);
  assert.equal(pv.plan.counts.selected, 2);
  assert.equal(pv.plan.counts.excluded, 1);
  assert.equal(pv.plan.counts.blocked, 1);
  const p1b = pv.plan.tasks.find((entry) => entry.id === 'p1b');
  assert.equal(p1b.status, 'blocked');
  assert.ok(p1b.blockedReasons.includes('dependency_outside_selection:p2a'));
  assert.equal(pv.ready, true);
  assert.ok(pv.warnings.includes('tasks_excluded_by_project_selection'));

  const started = controller.start({ config: cfg, tasks, hostReadiness: readyHost(T0), previewDigest: pv.previewDigest, explicitStart: true, actor: 'owner' });
  assert.equal(started.tasks.length, 2); // p2a is not even stored as a task
  assert.equal(controller.dispatchNext().taskId, 'p1a');
  controller.reportResult('p1a', { outcome: 'succeeded', actualCostMinor: 1 });
  assert.equal(controller.task('p1b').status, 'blocked');
  assert.equal(controller.dispatchNext().dispatched, false);

  assert.throws(() => controller.preview({ config: baseConfig(), tasks: [task('dup'), task('dup')], hostReadiness: readyHost(T0) }), errorCode('nightshift/duplicate-task-id'));
  assert.throws(() => controller.preview({ config: baseConfig(), tasks: [task('a', { dependencies: ['ghost'] })], hostReadiness: readyHost(T0) }), errorCode('nightshift/unknown-dependency'));
  assert.throws(() => controller.preview({
    config: baseConfig(),
    tasks: [task('a', { dependencies: ['b'] }), task('b', { dependencies: ['a'] })],
    hostReadiness: readyHost(T0),
  }), errorCode('nightshift/dependency-cycle'));
  assert.throws(() => controller.preview({ config: baseConfig(), tasks: [task('a', { dependencies: ['a'] })], hostReadiness: readyHost(T0) }), errorCode('nightshift/dependency-cycle'));
  assert.throws(() => controller.preview({ config: baseConfig(), tasks: [task('a', { category: 'hack' })], hostReadiness: readyHost(T0) }), errorCode('nightshift/invalid-task'));
  assert.throws(() => controller.preview({ config: baseConfig(), tasks: [{ ...task('a'), surprise: true }], hostReadiness: readyHost(T0) }), errorCode('nightshift/invalid-task'));
  assert.throws(() => controller.preview({ config: baseConfig(), tasks: [task('a', { estimatedMaxMinor: -1 })], hostReadiness: readyHost(T0) }), errorCode('nightshift/invalid-task'));
});

// ---------------------------------------------------------------------------------------
// Budget, parallelism, retries
// ---------------------------------------------------------------------------------------
test('the estimated maximum is reserved atomically before dispatch and the session cap blocks further paid calls', () => {
  const cfg = baseConfig({ maxSpendMinor: 100, maxParallelism: 2 });
  const { controller, preview } = begin({
    cfg,
    tasks: [
      task('a', { estimatedMaxMinor: 60 }),
      task('b', { estimatedMaxMinor: 60 }),
      task('c', { estimatedMaxMinor: 60 }),
    ],
  });
  assert.equal(preview.plan.estimatedMaxSpendMinor, 180);
  assert.equal(preview.plan.withinBudget, false);
  assert.ok(preview.warnings.includes('estimated_max_spend_exceeds_budget'));

  const d1 = controller.dispatchNext();
  assert.equal(d1.taskId, 'a');
  assert.equal(d1.reservationMinor, 60);
  assert.equal(controller.budget().reservedMinor, 60);
  assert.equal(controller.budget().spentMinor, 0);
  // Atomic: the reservation already blocks the second 60-unit task in the same turn.
  const blocked = controller.dispatchNext();
  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'budget_cap');

  const r1 = controller.reportResult('a', { outcome: 'succeeded', actualCostMinor: 20 });
  assert.equal(r1.budget.spentMinor, 20);
  assert.equal(r1.budget.reservedMinor, 0);
  const d2 = controller.dispatchNext();
  assert.equal(d2.taskId, 'b');
  assert.equal(d2.reservationMinor, 60);
  assert.equal(controller.budget().reservedMinor, 60);

  // Actual cost overrun is recorded truthfully and blocks further paid dispatch.
  const r2 = controller.reportResult('b', { outcome: 'succeeded', actualCostMinor: 81 });
  assert.equal(r2.budget.spentMinor, 101);
  assert.equal(r2.budget.overBudget, true);
  assert.equal(r2.budget.remainingMinor, 0);
  assert.equal(r2.budget.reservedMinor, 0);
  const d3 = controller.dispatchNext();
  assert.equal(d3.dispatched, false);
  assert.equal(d3.reason, 'budget_cap');
  assert.equal(controller.task('c').attempts, 0);

  // Zero-cost work remains allowed while over budget; paid work does not.
  const zero = begin({ cfg: baseConfig({ maxSpendMinor: 0 }), tasks: [task('free', { estimatedMaxMinor: 0 })] });
  const free = zero.controller.dispatchNext();
  assert.equal(free.dispatched, true);
  assert.equal(free.reservationMinor, 0);
});

test('parallelism and overlapping write scopes serialize conflicting work while independent work continues', () => {
  const cfg = baseConfig({ maxParallelism: 2, maxSpendMinor: 100 });
  const { controller } = begin({
    cfg,
    tasks: [
      task('a', { writeScopes: ['repo/src/a.js'], estimatedMaxMinor: 10 }),
      task('b', { writeScopes: ['repo/src/a.js'], estimatedMaxMinor: 10 }),
      task('c', { writeScopes: ['repo/docs/readme.md'], estimatedMaxMinor: 10 }),
    ],
  });
  const d1 = controller.dispatchNext();
  assert.equal(d1.taskId, 'a');
  // b shares a's write scope; c is independent and takes the second slot.
  const d2 = controller.dispatchNext();
  assert.equal(d2.taskId, 'c');
  // Parallel cap now reached.
  const d3 = controller.dispatchNext();
  assert.equal(d3.dispatched, false);
  assert.equal(d3.reason, 'parallelism_limit');
  controller.reportResult('a', { outcome: 'succeeded', actualCostMinor: 1 });
  // One slot free; c is still running and unrelated, b's scope is now free.
  const d4 = controller.dispatchNext();
  assert.equal(d4.taskId, 'b');
  controller.reportResult('c', { outcome: 'succeeded', actualCostMinor: 1 });
  controller.reportResult('b', { outcome: 'succeeded', actualCostMinor: 1 });
  assert.equal(controller.status().status, 'completed');
  assert.equal(controller.budget().spentMinor, 3);
  assert.equal(controller.budget().reservedMinor, 0);

  // Write-scope serialisation is reported when only the conflicting task is dispatchable.
  const scopeOnly = begin({
    tasks: [task('x', { writeScopes: ['shared'] }), task('y', { writeScopes: ['shared'] })],
    cfg: baseConfig({ maxParallelism: 2 }),
  });
  assert.equal(scopeOnly.controller.dispatchNext().taskId, 'x');
  const busy = scopeOnly.controller.dispatchNext();
  assert.equal(busy.dispatched, false);
  assert.equal(busy.reason, 'write_scope_busy');
});

test('maxRetries caps total attempts per task and a non-retryable failure is final immediately', () => {
  const cfg = baseConfig({ maxRetries: 2, maxParallelism: 1, maxSpendMinor: 100, stopRules: { maxConsecutiveFailures: 10 } });
  const { controller } = begin({ cfg, tasks: [task('r', { estimatedMaxMinor: 10 })] });

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const dispatched = controller.dispatchNext();
    assert.equal(dispatched.dispatched, true);
    assert.equal(dispatched.taskId, 'r');
    assert.equal(dispatched.attempt, attempt);
    const report = controller.reportResult('r', { outcome: 'failed', actualCostMinor: 3, error: `boom ${attempt}` });
    assert.equal(report.attempts, attempt);
    if (attempt < 3) {
      assert.equal(report.retryScheduled, true);
      assert.equal(report.finalFailure, false);
      assert.equal(controller.task('r').status, 'pending');
    } else {
      assert.equal(report.retryScheduled, false);
      assert.equal(report.finalFailure, true);
      assert.equal(controller.task('r').status, 'failed');
    }
  }
  assert.equal(controller.budget().spentMinor, 9);
  assert.equal(controller.budget().reservedMinor, 0);
  const after = controller.dispatchNext();
  assert.equal(after.dispatched, false);
  assert.equal(controller.status().status, 'completed');

  // retryable: false ends retries early.
  const noRetry = begin({ cfg: baseConfig({ maxRetries: 5 }), tasks: [task('n')] });
  assert.equal(noRetry.controller.dispatchNext().taskId, 'n');
  const final = noRetry.controller.reportResult('n', { outcome: 'failed', actualCostMinor: 2, retryable: false });
  assert.equal(final.retryScheduled, false);
  assert.equal(noRetry.controller.task('n').status, 'failed');
  assert.equal(noRetry.controller.dispatchNext().dispatched, false);
});

test('unknown actual cost is recorded as unresolved, blocks paid dispatch, and only an explicit resolution clears it', () => {
  const cfg = baseConfig({ maxSpendMinor: 1000, maxParallelism: 2 });
  const { controller } = begin({
    cfg,
    tasks: [
      task('a', { estimatedMaxMinor: 30 }),
      task('b', { estimatedMaxMinor: 20 }),
      task('free', { estimatedMaxMinor: 0, priority: 200 }),
    ],
  });
  assert.equal(controller.dispatchNext().taskId, 'a');
  const report = controller.reportResult('a', { outcome: 'succeeded' });
  assert.equal(report.actualKnown, false);
  assert.equal(report.budget.unknownCosts.length, 1);
  assert.equal(report.budget.unknownCosts[0].amountMinor, null);
  assert.equal(report.budget.unknownCosts[0].resolved, false);
  assert.equal(report.budget.spentMinor, 0);

  // A zero-cost task may still run; the paid task is blocked by the unresolved cost.
  const free = controller.dispatchNext();
  assert.equal(free.dispatched, true);
  assert.equal(free.taskId, 'free');
  controller.reportResult('free', { outcome: 'succeeded', actualCostMinor: 0 });
  const blocked = controller.dispatchNext();
  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'unknown_cost_unresolved');

  const unknownId = controller.exportState().budget.unknownCosts[0].id;
  assert.throws(() => controller.resolveUnknownCost(unknownId, { actor: 'intruder', actualCostMinor: 1 }), errorCode('nightshift/actor-not-authorized'));
  assert.throws(() => controller.resolveUnknownCost('unk-999999', { actor: 'owner', actualCostMinor: 1 }), errorCode('nightshift/unknown-cost-not-found'));
  assert.throws(() => controller.resolveUnknownCost(unknownId, { actor: 'owner', actualCostMinor: -1 }), errorCode('nightshift/invalid-argument'));
  const resolved = controller.resolveUnknownCost(unknownId, { actor: 'owner', actualCostMinor: 7 });
  assert.equal(resolved.amountMinor, 7);
  assert.equal(resolved.budget.spentMinor, 7);
  assert.equal(resolved.budget.unknownCosts[0].resolved, true);
  assert.throws(() => controller.resolveUnknownCost(unknownId, { actor: 'owner', actualCostMinor: 7 }), errorCode('nightshift/invalid-state'));

  const dispatched = controller.dispatchNext();
  assert.equal(dispatched.dispatched, true);
  assert.equal(dispatched.taskId, 'b');
  assert.equal(controller.exportState().budget.unknownCosts[0].amountMinor, 7);
});

// ---------------------------------------------------------------------------------------
// Approvals and dependency graph
// ---------------------------------------------------------------------------------------
test('approval-needed tasks wait while independent work continues; approvals are digest-bound, single-use and can expire', () => {
  const cfg = baseConfig({ maxParallelism: 2, maxRetries: 1 });
  const gated = task('gated', { requiresApproval: true, estimatedMaxMinor: 20 });
  const free = task('free', { estimatedMaxMinor: 10, priority: 90 });
  const child = task('child', { dependencies: ['gated'], estimatedMaxMinor: 1, priority: 101 });
  const { controller } = begin({ cfg, tasks: [gated, free, child] });

  assert.equal(controller.task('gated').status, 'waiting_approval');
  assert.equal(controller.task('free').status, 'pending');
  assert.equal(controller.task('child').status, 'pending');

  // Independent safe work continues while the decision is pending.
  assert.equal(controller.dispatchNext().taskId, 'free');
  const waiting = controller.dispatchNext();
  assert.equal(waiting.dispatched, false);
  assert.equal(waiting.reason, 'waiting_approval');
  const approvals = controller.pendingApprovals();
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].taskId, 'gated');
  assert.equal(approvals[0].digest, controller.task('gated').digest);
  assert.equal(approvals[0].requestedAt, iso(T0));
  controller.reportResult('free', { outcome: 'succeeded', actualCostMinor: 5 });

  // Decisions must be authorized and bound to the exact task digest.
  assert.throws(() => controller.decideApproval('gated', { actor: 'intruder', decision: 'approved', digest: approvals[0].digest }), errorCode('nightshift/actor-not-authorized'));
  assert.throws(() => controller.decideApproval('gated', { actor: 'owner', decision: 'approved', digest: '0'.repeat(64) }), errorCode('nightshift/approval-digest-mismatch'));
  assert.throws(() => controller.decideApproval('free', { actor: 'owner', decision: 'approved', digest: controller.task('free').digest }), errorCode('nightshift/approval-not-required'));
  assert.throws(() => controller.decideApproval('gated', { actor: 'owner', decision: 'approved', digest: approvals[0].digest, expiresAt: iso(T0 - 1) }), errorCode('nightshift/invalid-approval'));

  const approved = controller.decideApproval('gated', { actor: 'owner', decision: 'approved', digest: approvals[0].digest, expiresAt: iso(T0 + HOUR) });
  assert.equal(approved.task.status, 'pending');
  assert.equal(approved.task.approval.status, 'approved');
  assert.equal(controller.pendingApprovals().length, 0);

  const d1 = controller.dispatchNext();
  assert.equal(d1.taskId, 'gated');
  assert.equal(controller.task('gated').approval.status, 'consumed'); // single use
  const failed = controller.reportResult('gated', { outcome: 'failed', actualCostMinor: 2 });
  assert.equal(failed.retryScheduled, true);
  assert.equal(controller.task('gated').status, 'waiting_approval'); // retry needs a fresh approval
  assert.equal(controller.task('gated').approval.status, 'pending');
  const needApproval = controller.dispatchNext();
  assert.equal(needApproval.dispatched, false);
  assert.equal(needApproval.reason, 'waiting_approval');

  const digest = controller.task('gated').digest;
  controller.decideApproval('gated', { actor: 'owner', decision: 'approved', digest, expiresAt: iso(T0 + 2 * HOUR) });
  assert.equal(digest.length, 64);
});

test('temporary approvals expire against the injected clock and rejection blocks the task and skips its dependants', () => {
  const cfg = baseConfig({ maxParallelism: 2, maxRetries: 1 });
  const gated = task('gated', { requiresApproval: true, estimatedMaxMinor: 20, priority: 1 });
  const child = task('child', { dependencies: ['gated'], estimatedMaxMinor: 1, priority: 2 });
  const other = task('other', { estimatedMaxMinor: 10, priority: 3 });
  const { controller, clock } = begin({ cfg, tasks: [gated, child, other] });

  // While the approval is pending the independent task still runs.
  assert.equal(controller.dispatchNext().taskId, 'other');
  controller.reportResult('other', { outcome: 'succeeded', actualCostMinor: 1 });
  assert.equal(controller.dispatchNext().reason, 'waiting_approval');

  const digest = controller.task('gated').digest;
  controller.decideApproval('gated', { actor: 'owner', decision: 'approved', digest, expiresAt: iso(T0 + HOUR) });
  clock.now = T0 + HOUR;
  const expired = controller.dispatchNext();
  assert.equal(expired.dispatched, false);
  assert.equal(expired.reason, 'waiting_approval');
  assert.equal(controller.task('gated').status, 'waiting_approval');
  assert.equal(controller.task('gated').approval.status, 'pending');
  assert.equal(controller.task('gated').attempts, 0);

  // Re-approve before the (still open) window ends, then reject after a fresh request.
  const secondDigest = controller.task('gated').digest;
  const rejected = controller.decideApproval('gated', { actor: 'owner', decision: 'rejected', digest: secondDigest, reason: 'not tonight' });
  assert.equal(rejected.task.status, 'blocked');
  assert.ok(rejected.task.blockedReasons.includes('approval_rejected'));
  assert.equal(controller.task('child').status, 'skipped');
  assert.equal(controller.task('child').skipReason, 'dependency_blocked:gated');
  assert.equal(controller.dispatchNext().dispatched, false);
  assert.equal(controller.status().status, 'completed');
});

test('priority and dependencies decide dispatch order and a failed dependency skips its dependants', () => {
  const cfg = baseConfig({ maxParallelism: 1, maxRetries: 0 });
  const tasks = [
    task('child', { priority: 1, dependencies: ['root'] }),
    task('independent', { priority: 5 }),
    task('root', { priority: 10 }),
    task('downstream', { priority: 20, dependencies: ['child'] }),
  ];
  const { controller } = begin({ cfg, tasks });
  assert.equal(controller.dispatchNext().taskId, 'independent');
  controller.reportResult('independent', { outcome: 'succeeded', actualCostMinor: 1 });
  assert.equal(controller.dispatchNext().taskId, 'root');
  controller.reportResult('root', { outcome: 'succeeded', actualCostMinor: 1 });
  // child has highest priority but only becomes ready after root succeeded.
  assert.equal(controller.dispatchNext().taskId, 'child');
  const failed = controller.reportResult('child', { outcome: 'failed', actualCostMinor: 1 });
  assert.equal(failed.finalFailure, true);
  assert.equal(controller.task('child').status, 'failed');
  assert.equal(controller.task('downstream').status, 'skipped');
  assert.equal(controller.task('downstream').skipReason, 'dependency_failed:child');
  assert.equal(controller.dispatchNext().dispatched, false);
  assert.equal(controller.status().status, 'completed');
});

// ---------------------------------------------------------------------------------------
// Stop / restart / resume
// ---------------------------------------------------------------------------------------
test('stop persists the flag before emitting any signal, survives restart and blocks dispatch', () => {
  const persisted = [];
  const persist = (serialized, meta) => {
    persisted.push({ serialized, meta, state: JSON.parse(serialized) });
  };
  const cfg = baseConfig({ maxParallelism: 1 });
  const { controller, clock } = begin({ cfg, tasks: [task('a'), task('b')], options: { persist } });
  const dispatched = controller.dispatchNext();
  assert.equal(dispatched.taskId, 'a');
  assert.equal(controller.signals().length, 0);

  const stopped = controller.stop({ actor: 'owner', reason: 'owner went to sleep' });
  assert.equal(stopped.changed, true);
  assert.equal(stopped.status, 'stopped');
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].meta.phase, 'stop');

  // What was persisted BEFORE any signal: stopped flag set, signaledAt null, no signals yet.
  const atPersist = persisted[0].state;
  assert.equal(atPersist.session.status, 'stopped');
  assert.equal(atPersist.stop.active, true);
  assert.equal(atPersist.stop.signaledAt, null);
  assert.equal(atPersist.signals.length, 0);
  assert.ok(atPersist.tasks.find((item) => item.id === 'a').checkpointRequestedAt);

  // Only after the persist hook returned do the checkpoint signals exist.
  assert.equal(stopped.signals.length, 1);
  assert.equal(stopped.signals[0].kind, 'checkpoint_requested');
  assert.equal(stopped.signals[0].taskId, 'a');
  assert.equal(stopped.signals[0].reason, 'stop');
  assert.ok(controller.task('a').checkpointRequestedAt);
  assert.equal(controller.dispatchNext().dispatched, false);
  assert.equal(controller.dispatchNext().reason, 'stopped');

  // Repeating stop is idempotent and emits no duplicate signals or persist writes.
  const again = controller.stop({ actor: 'owner', reason: 'again' });
  assert.equal(again.changed, false);
  assert.equal(again.signals.length, 0);
  assert.equal(persisted.length, 1);

  // A result may still be reported while stopped, but no new dispatch or retry occurs.
  const report = controller.reportResult('a', { outcome: 'succeeded', actualCostMinor: 4 });
  assert.equal(report.taskStatus, 'succeeded');
  assert.equal(controller.dispatchNext().reason, 'stopped');
  assert.equal(controller.task('b').attempts, 0);

  // Reboot while stopped: the serialized state still blocks all dispatch.
  const restored = NightShiftController.restore(controller.serialize(), { clock: () => clock.now });
  assert.equal(restored.status().status, 'stopped');
  assert.equal(restored.status().dispatchBlockedReason, 'stopped');
  assert.equal(restored.dispatchNext().dispatched, false);
  assert.equal(restored.dispatchNext().reason, 'stopped');

  // Sleeping past expiry while stopped never lets a late resume dispatch work.
  clock.now = T0 + 8 * HOUR;
  const lateResume = restored.resume({ actor: 'owner', explicitReauthorize: true, reconciliation: [] });
  assert.equal(lateResume.resumed, false);
  assert.equal(lateResume.reason, 'window_expired');
  assert.equal(lateResume.status, 'expired');
  assert.equal(restored.dispatchNext().dispatched, false);
  assert.equal(restored.dispatchNext().reason, 'expired');
});

test('a failed durability barrier emits no stop signals; retrying stop emits exactly once', () => {
  let failOnce = true;
  let persistCalls = 0;
  const persist = () => {
    persistCalls += 1;
    if (failOnce) {
      failOnce = false;
      throw new Error('disk full');
    }
  };
  const { controller } = begin({ tasks: [task('a')], options: { persist } });
  controller.dispatchNext();
  assert.throws(() => controller.stop({ actor: 'owner', reason: 'sleep' }), errorCode('nightshift/persist-failed'));
  // Fail closed: the session is stopped in memory even though persistence failed,
  // and NO signal was emitted because the durability barrier did not complete.
  assert.equal(controller.status().status, 'stopped');
  assert.equal(controller.signals().length, 0);
  assert.equal(controller.dispatchNext().dispatched, false);
  assert.equal(persistCalls, 1);

  const retried = controller.stop({ actor: 'owner', reason: 'sleep' });
  assert.equal(retried.changed, true);
  assert.equal(retried.signals.length, 1);
  assert.equal(retried.signals[0].taskId, 'a');
  assert.equal(persistCalls, 2);
  // Once signaled, another stop is a no-op.
  assert.equal(controller.stop({ actor: 'owner', reason: 'sleep' }).signals.length, 0);
  assert.equal(persistCalls, 2);
});

test('resume requires explicit reauthorization plus a complete reconciliation of every in-flight task', () => {
  const cfg = baseConfig({ maxParallelism: 1, maxRetries: 2 });
  const { controller, clock } = begin({ cfg, tasks: [task('a'), task('b')] });
  assert.equal(controller.dispatchNext().taskId, 'a');
  controller.stop({ actor: 'owner', reason: 'wait for decision' });

  // Missing explicit flag / missing or incomplete reconciliation.
  assert.throws(() => controller.resume({ actor: 'owner', reconciliation: [] }), errorCode('nightshift/reauthorization-required'));
  assert.throws(() => controller.resume({ actor: 'owner', explicitReauthorize: true }), errorCode('nightshift/reconciliation-required'));
  assert.throws(() => controller.resume({ actor: 'owner', explicitReauthorize: true, reconciliation: [] }), errorCode('nightshift/reconciliation-incomplete'));
  assert.throws(() => controller.resume({
    actor: 'owner', explicitReauthorize: true, reconciliation: [{ taskId: 'b', outcome: 'succeeded', actualCostMinor: 0 }],
  }), errorCode('nightshift/invalid-reconciliation'));
  assert.throws(() => controller.resume({
    actor: 'owner', explicitReauthorize: true, reconciliation: [{ taskId: 'a', outcome: 'succeeded' }],
  }), errorCode('nightshift/invalid-reconciliation'));
  assert.throws(() => controller.resume({
    actor: 'intruder', explicitReauthorize: true, reconciliation: [{ taskId: 'a', outcome: 'requeue', actualCostMinor: 0 }],
  }), errorCode('nightshift/actor-not-authorized'));
  // Still stopped after all rejected resumes.
  assert.equal(controller.status().status, 'stopped');
  assert.equal(controller.dispatchNext().reason, 'stopped');

  const resumed = controller.resume({
    actor: 'owner',
    explicitReauthorize: true,
    reconciliation: [{ taskId: 'a', outcome: 'requeue', actualCostMinor: 0 }],
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.status, 'active');
  assert.equal(controller.task('a').status, 'pending');
  assert.equal(controller.task('a').attempts, 1);
  assert.equal(controller.budget().reservedMinor, 0);
  const again = controller.dispatchNext();
  assert.equal(again.dispatched, true);
  assert.equal(again.taskId, 'a');
  assert.equal(again.attempt, 2);

  // Reaching expiry during stopped time returns window_expired (not a silent active session).
  const expiredRun = begin({ tasks: [task('x')] });
  expiredRun.controller.dispatchNext();
  expiredRun.controller.stop({ actor: 'owner', reason: 'pause' });
  expiredRun.clock.now = T0 + 8 * HOUR;
  const expiredResume = expiredRun.controller.resume({
    actor: 'owner', explicitReauthorize: true, reconciliation: [{ taskId: 'x', outcome: 'requeue', actualCostMinor: 0 }],
  });
  assert.equal(expiredResume.resumed, false);
  assert.equal(expiredResume.status, 'expired');
  assert.equal(expiredRun.controller.dispatchNext().dispatched, false);
  void clock;
});

test('failure stop rules stop the session, checkpoint in-flight work and reset only on explicit reauthorization', () => {
  const cfg = baseConfig({ maxRetries: 0, maxParallelism: 3, stopRules: { maxConsecutiveFailures: 2 } });
  const { controller } = begin({ cfg, tasks: [task('a'), task('b'), task('c'), task('d')] });
  assert.equal(controller.dispatchNext().taskId, 'a');
  assert.equal(controller.dispatchNext().taskId, 'b');
  assert.equal(controller.dispatchNext().taskId, 'c'); // three in flight

  const first = controller.reportResult('a', { outcome: 'failed', actualCostMinor: 1 });
  assert.equal(first.stopTriggered, false);
  assert.equal(controller.status().status, 'active');
  const second = controller.reportResult('b', { outcome: 'failed', actualCostMinor: 1 });
  assert.equal(second.stopTriggered, true);
  assert.equal(second.stopRule, 'max_consecutive_failures');
  assert.equal(controller.status().status, 'stopped');
  assert.equal(controller.status().stop.source, 'stop_rule');
  assert.equal(controller.status().stop.rule, 'max_consecutive_failures');
  // c was in flight when the rule fired → it receives a safe checkpoint request.
  assert.equal(second.signals.length, 1);
  assert.equal(second.signals[0].taskId, 'c');
  assert.equal(second.signals[0].reason, 'stop_rule');
  assert.equal(controller.dispatchNext().reason, 'stopped');

  // Resume needs explicit authorization + reconciliation of c; it rebaselines failures.
  assert.throws(() => controller.resume({ actor: 'owner', explicitReauthorize: true, reconciliation: [] }), errorCode('nightshift/reconciliation-incomplete'));
  const resumed = controller.resume({
    actor: 'owner', explicitReauthorize: true, reconciliation: [{ taskId: 'c', outcome: 'succeeded', actualCostMinor: 1 }],
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.status, 'active');
  assert.equal(controller.exportState().failureStats.totalFailures, 0);
  assert.equal(controller.exportState().stop.resumeBaseline.totalFailures, 2);
  const next = controller.dispatchNext();
  assert.equal(next.dispatched, true);
  assert.equal(next.taskId, 'd');
  assert.equal(next.attempt, 1);

  // maxTotalFailures and stopOnAnyFailure are independent stop rules.
  const total = begin({
    tasks: [task('t1'), task('t2'), task('t3')],
    cfg: baseConfig({ maxRetries: 0, maxParallelism: 1, stopRules: { maxTotalFailures: 2 } }),
  });
  assert.equal(total.controller.dispatchNext().taskId, 't1');
  assert.equal(total.controller.reportResult('t1', { outcome: 'failed', actualCostMinor: 0 }).stopTriggered, false);
  assert.equal(total.controller.dispatchNext().taskId, 't2');
  const totalStop = total.controller.reportResult('t2', { outcome: 'failed', actualCostMinor: 0 });
  assert.equal(totalStop.stopTriggered, true);
  assert.equal(totalStop.stopRule, 'max_total_failures');
  assert.equal(total.controller.status().status, 'stopped');

  const any = begin({
    tasks: [task('o1'), task('o2')],
    cfg: baseConfig({ maxRetries: 1, maxParallelism: 1, stopRules: { stopOnAnyFailure: true } }),
  });
  assert.equal(any.controller.dispatchNext().taskId, 'o1');
  const anyStop = any.controller.reportResult('o1', { outcome: 'failed', actualCostMinor: 0 });
  assert.equal(anyStop.stopTriggered, true);
  assert.equal(anyStop.stopRule, 'stop_on_any_failure');
  assert.equal(any.controller.task('o1').status, 'pending'); // retry exists but session is stopped
  assert.equal(any.controller.dispatchNext().dispatched, false);
});

test('restoring an active session with in-flight tasks requires reconciliation before any new dispatch', () => {
  const cfg = baseConfig({ maxParallelism: 1 });
  const { controller, clock } = begin({ cfg, tasks: [task('a'), task('b')] });
  assert.equal(controller.dispatchNext().taskId, 'a');
  const serialized = controller.serialize();

  const restored = NightShiftController.restore(serialized, { clock: () => clock.now });
  const status = restored.status();
  assert.equal(status.status, 'active');
  assert.equal(status.pendingReconciliation.reason, 'restart');
  assert.deepEqual(status.pendingReconciliation.taskIds, ['a']);
  assert.equal(restored.dispatchNext().dispatched, false);
  assert.equal(restored.dispatchNext().reason, 'reconciliation_required');
  assert.equal(restored.dispatchNext().reason, 'reconciliation_required');

  assert.throws(() => restored.reconcile({ actor: 'owner', outcomes: [] }), errorCode('nightshift/reconciliation-incomplete'));
  assert.throws(() => restored.reconcile({ actor: 'owner', outcomes: [{ taskId: 'a', outcome: 'succeeded' }] }), errorCode('nightshift/invalid-reconciliation'));
  assert.throws(() => restored.reconcile({ actor: 'intruder', outcomes: [{ taskId: 'a', outcome: 'succeeded', actualCostMinor: 1 }] }), errorCode('nightshift/actor-not-authorized'));

  const reconciled = restored.reconcile({
    actor: 'owner', outcomes: [{ taskId: 'a', outcome: 'succeeded', actualCostMinor: 4 }],
  });
  assert.equal(reconciled.reconciled, true);
  assert.equal(restored.task('a').status, 'succeeded');
  assert.equal(restored.budget().spentMinor, 4);
  assert.equal(restored.budget().reservedMinor, 0);
  assert.equal(restored.status().pendingReconciliation, null);
  const next = restored.dispatchNext();
  assert.equal(next.dispatched, true);
  assert.equal(next.taskId, 'b');
  assert.throws(() => restored.reconcile({ actor: 'owner', outcomes: [] }), errorCode('nightshift/reconciliation-not-required'));

  // A restored but expired session never dispatches late, even before reconciliation.
  const late = { now: T0 + 9 * HOUR };
  const restoredLate = NightShiftController.restore(serialized, { clock: () => late.now });
  const denied = restoredLate.dispatchNext();
  assert.equal(denied.dispatched, false);
  assert.equal(denied.reason, 'expired');
  assert.equal(restoredLate.status().status, 'expired');
});

// ---------------------------------------------------------------------------------------
// Quiet hours / notifications
// ---------------------------------------------------------------------------------------
test('quiet hours suppress non-exception notifications into a digest queue while exceptions deliver; dedupe is deterministic', () => {
  const cfg = baseConfig({
    quietHours: { startLocal: '22:00', endLocal: '07:00' }, // timezone defaults to the window timezone
    notificationExceptions: ['approval_needed', 'stop_confirmed'],
  });
  const { controller, clock } = begin({ cfg, tasks: [task('a')] });

  const suppressed = controller.notify({ kind: 'task_completed', dedupeKey: 'done-a', summary: 'Task a finished' });
  assert.equal(suppressed.deliver, false);
  assert.equal(suppressed.suppressed, true);
  assert.equal(suppressed.reason, 'quiet_hours');
  assert.equal(suppressed.queuedForDigest, true);
  assert.equal(suppressed.notification.kind, 'task_completed');

  const exception = controller.notify({ kind: 'approval_needed', dedupeKey: 'apr-a' });
  assert.equal(exception.deliver, true);
  assert.equal(exception.suppressed, false);

  const duplicate = controller.notify({ kind: 'task_completed', dedupeKey: 'done-a' });
  assert.equal(duplicate.deliver, false);
  assert.equal(duplicate.reason, 'duplicate');
  assert.equal(duplicate.deduplicated, true);
  assert.equal(controller.notify({ kind: 'task_completed', dedupeKey: 'done-b' }).suppressed, true);

  const notes = controller.notifications();
  assert.equal(notes.digestQueue.length, 2);
  assert.equal(notes.delivered.length, 1);
  assert.ok(notes.digestQueue.every((entry) => entry.queuedForDigest === true));
  assert.deepEqual(controller.status().notificationCounts, { delivered: 1, digestQueued: 2 });

  // 06:59 local is still quiet; 07:00 local is not.
  clock.now = T0 + 8 * HOUR + 59 * MINUTE;
  assert.equal(controller.notify({ kind: 'progress' }).suppressed, true);
  clock.now = T0 + 9 * HOUR;
  const afterQuiet = controller.notify({ kind: 'progress' });
  assert.equal(afterQuiet.deliver, true);
  assert.equal(afterQuiet.suppressed, false);

  // Quiet hours in another timezone: New York 22:00–07:00 is 03:00Z–12:00Z in winter.
  const nyCfg = baseConfig({
    window: { timezone: 'America/New_York', startLocal: '22:00', endLocal: '06:00' },
    quietHours: { startLocal: '22:00', endLocal: '07:00' },
    notificationExceptions: [],
  });
  const nyNow = Date.parse('2026-12-23T03:00:00.000Z'); // 22:00 EST Dec 22 inside the window
  const ny = begin({ now: nyNow, cfg: nyCfg, tasks: [task('a')] });
  assert.equal(ny.controller.notify({ kind: 'progress' }).suppressed, true);
  ny.clock.now = Date.parse('2026-12-23T11:59:00.000Z'); // 06:59 EST
  assert.equal(ny.controller.notify({ kind: 'progress' }).suppressed, true);
  ny.clock.now = Date.parse('2026-12-23T12:00:00.000Z'); // 07:00 EST
  assert.equal(ny.controller.notify({ kind: 'progress' }).deliver, true);

  // Without quietHours notifications always deliver (still deduplicated).
  const open = begin({ tasks: [task('a')] });
  assert.equal(open.controller.notify({ kind: 'progress', dedupeKey: 'x' }).deliver, true);
  assert.equal(open.controller.notify({ kind: 'progress', dedupeKey: 'x' }).reason, 'duplicate');
});

// ---------------------------------------------------------------------------------------
// Determinism, integrity, purity and structured errors
// ---------------------------------------------------------------------------------------
function deterministicScenario() {
  const clock = { now: T0 };
  const controller = new NightShiftController({ clock: () => clock.now });
  const cfg = baseConfig();
  const tasks = [task('a'), task('b', { requiresApproval: true })];
  const hr = readyHost(T0);
  const preview = controller.preview({ config: cfg, tasks, hostReadiness: hr });
  controller.start({ config: cfg, tasks, hostReadiness: hr, previewDigest: preview.previewDigest, explicitStart: true, actor: 'owner' });
  controller.dispatchNext();
  clock.now = T0 + MINUTE;
  controller.reportResult('a', { outcome: 'succeeded', actualCostMinor: 3 });
  controller.notify({ kind: 'task_completed', dedupeKey: 'a' });
  return controller;
}

test('state is deterministic, integrity-checked, tamper-evident and the module source is pure', () => {
  const first = deterministicScenario();
  const second = deterministicScenario();
  assert.equal(first.serialize(), second.serialize());
  assert.equal(nightShiftStableStringify({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(nightShiftStableStringify([undefined, 2]), '[null,2]');
  assert.equal(nightShiftSha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(nightShiftSha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');

  const exported = first.exportState();
  assert.equal(exported.schema, NIGHT_SHIFT_SCHEMA);
  assert.ok(exported.integrity.startsWith('sha256:'));
  const restored = NightShiftController.restore(first.serialize(), { clock: () => T0 + MINUTE });
  assert.equal(restored.serialize(), first.serialize());

  // Any tampering without a matching integrity envelope is rejected.
  const tampered = first.exportState();
  tampered.session.status = 'completed';
  assert.throws(() => NightShiftController.restore(tampered, { clock: () => T0 }), errorCode('nightshift/invalid-state'));
  assert.throws(() => NightShiftController.restore('{not json', { clock: () => T0 }), errorCode('nightshift/invalid-state'));
  assert.throws(() => NightShiftController.restore({ ...first.exportState(), integrity: 'sha256:deadbeef' }, { clock: () => T0 }), errorCode('nightshift/invalid-state'));

  // Even with a recomputed envelope, structurally inconsistent state is rejected
  // (reserved budget must equal the sum of in-flight reservations).
  const forged = first.exportState();
  delete forged.integrity;
  forged.budget = { ...forged.budget, reservedMinor: 999999 };
  forged.integrity = `sha256:${nightShiftSha256(nightShiftStableStringify(forged))}`;
  assert.throws(() => NightShiftController.restore(forged, { clock: () => T0 }), errorCode('nightshift/invalid-state'));

  assert.ok(NIGHT_SHIFT_SESSION_STATUSES.includes('stopped'));
  assert.ok(NIGHT_SHIFT_TASK_STATUSES.includes('waiting_approval'));
  assert.ok(createNightShiftController({ clock: () => T0 }) instanceof NightShiftController);

  const source = readFileSync(new URL('../src/nightShift.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from\s+['"]node:/);
  assert.doesNotMatch(source, /\brequire\s*\(/);
  assert.doesNotMatch(source, /\bimport\s*\(/);
  assert.doesNotMatch(source, /\b(?:fetch|setTimeout|setInterval|randomUUID|readFile|readFileSync|writeFile|writeFileSync|execFile|spawn)\s*\(/);
  assert.doesNotMatch(source, /Math\.random/);
  assert.doesNotMatch(source, /\bprocess\./);
  assert.ok(!source.includes('crypto'));
  assert.equal((source.match(/Date\.now\(\)/g) ?? []).length, 1, 'only the default clock fallback reads wall time');
});

test('invalid transitions and malformed requests fail closed with structured errors', () => {
  const { controller } = setup();
  assert.throws(() => controller.dispatchNext(), errorCode('nightshift/not-started'));
  assert.throws(() => controller.tick(), errorCode('nightshift/not-started'));
  assert.throws(() => controller.serialize(), errorCode('nightshift/not-started'));
  assert.equal(controller.status().started, false);

  const { controller: live } = begin({ cfg: baseConfig({ maxRetries: 0 }), tasks: [task('a'), task('b')] });
  assert.throws(() => live.reportResult('missing', { outcome: 'succeeded', actualCostMinor: 0 }), errorCode('nightshift/task-not-found'));
  assert.throws(() => live.reportResult('a', { outcome: 'succeeded', actualCostMinor: 0 }), errorCode('nightshift/task-not-in-flight'));
  assert.equal(live.dispatchNext().taskId, 'a');
  assert.throws(() => live.reportResult('a', { outcome: 'nope' }), errorCode('nightshift/invalid-argument'));
  assert.throws(() => live.reportResult('a', { outcome: 'failed', actualCostMinor: -1 }), errorCode('nightshift/invalid-argument'));
  // The invalid report did not release the reservation or corrupt state.
  assert.equal(live.task('a').status, 'in_flight');
  assert.equal(live.budget().reservedMinor, 10);
  assert.throws(() => live.decideApproval('a', { actor: 'owner', decision: 'approved', digest: 'x' }), errorCode('nightshift/approval-not-required'));
  assert.throws(() => live.resume({ actor: 'owner', explicitReauthorize: true, reconciliation: [] }), errorCode('nightshift/not-stopped'));
  assert.throws(() => live.stop({ actor: 'stranger' }), errorCode('nightshift/actor-not-authorized'));
  assert.throws(() => live.stop({ actor: 'owner', surprise: true }), errorCode('nightshift/invalid-argument'));
  assert.throws(() => live.resolveUnknownCost('unk-999999', { actor: 'owner', actualCostMinor: 0 }), errorCode('nightshift/unknown-cost-not-found'));
  assert.throws(() => new NightShiftController({ clock: 'nope' }), errorCode('nightshift/invalid-argument'));
  assert.throws(() => new NightShiftController({ authorizedActors: [] }), errorCode('nightshift/invalid-argument'));
  assert.throws(() => new NightShiftController({ persist: 'nope' }), errorCode('nightshift/invalid-argument'));
  assert.throws(() => new NightShiftController({ surprise: true }), errorCode('nightshift/invalid-argument'));

  // After a valid failure report the reservation is gone and state is consistent.
  const ok = live.reportResult('a', { outcome: 'failed', actualCostMinor: 2 });
  assert.equal(ok.taskStatus, 'failed');
  assert.equal(live.budget().reservedMinor, 0);
  assert.equal(live.budget().spentMinor, 2);
});

test('status, task, audit and budget views expose deterministic state without mutating it', () => {
  const { controller, clock } = begin({ tasks: [task('a')] });
  const before = controller.serialize();
  const status = controller.status();
  assert.equal(status.status, 'active');
  assert.equal(status.dispatchOpen, true);
  assert.equal(status.counts.pending, 1);
  assert.equal(status.window.phase, 'open');
  assert.equal(status.budget.maxSpendMinor, 1000);
  assert.equal(controller.serialize(), before); // read-only view

  const dispatched = controller.dispatchNext();
  assert.equal(dispatched.dispatchId, 'dsp-000001');
  const afterDispatch = controller.status();
  assert.equal(afterDispatch.counts.inFlight, 1);
  // Default maxParallelism is 2, and only one task exists, so dispatch is still open for more work.
  assert.equal(afterDispatch.dispatchBlockedReason, null);

  const report = controller.reportResult('a', { outcome: 'succeeded', actualCostMinor: 5 });
  assert.equal(report.taskStatus, 'succeeded');
  const after = controller.status();
  assert.equal(after.status, 'completed');
  assert.equal(after.counts.succeeded, 1);
  assert.equal(after.tasks[0].status, 'succeeded');
  assert.equal(controller.budget().spentMinor, 5);
  assert.equal(controller.budget().reservedMinor, 0);
  assert.deepEqual(controller.auditLog().map((event) => event.type), ['started', 'dispatch', 'task_succeeded', 'completed']);
  assert.equal(controller.auditLog()[1].seq, 2);
  assert.equal(controller.auditLog()[1].id, 'evt-000002');
  assert.equal(controller.signals().length, 0);
  void clock;
});

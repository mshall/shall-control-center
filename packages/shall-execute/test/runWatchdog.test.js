import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STATE_SCHEMA, DECISION_SCHEMA, EVENT_SCHEMA,
  DEFAULT_WATCHDOG_POLICY, SIDE_EFFECT_STATES, CONDITION_PRIORITY,
  createWatchdogState, applyWatchdogObservation,
  serializeWatchdogState, deserializeWatchdogState, serializeWatchdogDecision,
  stableStringify, boundedBackoffMs, normalizeWatchdogPolicy, RunWatchdog,
} from '../src/runWatchdog.js';

/**
 * Small fake-clock world. All timestamps are supplied by the test; the module
 * never reads a clock. `observe` fills in seq/at/runId defaults so a test can
 * stay focused on the observation payload.
 */
function makeWorld(policyOverrides = {}) {
  const world = {
    state: createWatchdogState(policyOverrides),
    now: 1_000_000,
    _seq: new Map(),
    history: [],
    advance(ms) {
      world.now += ms;
      return world.now;
    },
    observe(fields = {}) {
      const runId = fields.runId ?? 'run-1';
      const seq = fields.seq ?? ((world._seq.get(runId) ?? 0) + 1);
      world._seq.set(runId, seq);
      const first = !world.state.runs[runId];
      const observation = {
        seq,
        at: world.now,
        runId,
        ...(first ? { provider: 'provider-a' } : {}),
        ...fields,
      };
      const result = applyWatchdogObservation(world.state, observation);
      world.state = result.state;
      world.history.push({ ...result, observation });
      return { ...result, observation };
    },
    last() {
      return world.history[world.history.length - 1];
    },
  };
  return world;
}

/* ------------------------------------------------------------------------- */
/* 1. Healthy slow run / long build vs stall                                  */
/* ------------------------------------------------------------------------- */

test('healthy long build: steady progress tokens keep a run healthy past the no-progress timeout', () => {
  const w = makeWorld({ noProgressTimeoutMs: 5_000, heartbeatTimeoutMs: 2_000, repeatedDiffThreshold: 5 });

  const conditions = [];
  for (let i = 0; i < 8; i += 1) {
    const res = w.observe({
      heartbeatAt: w.now,
      progressTokens: i + 1,
      diffDigest: `diff:${i}`,
      toolCalls: i + 1,
      newToolCalls: [{ name: 'edit_file', argsDigest: `args-${i}` }],
      tokensUsed: (i + 1) * 100,
    });
    assert.equal(res.decision.action, 'continue');
    assert.ok(['healthy', 'long_build'].includes(res.decision.condition));
    assert.equal(res.decision.checkpoint.recommended, false);
    assert.equal(res.decision.backoff, null);
    conditions.push(res.decision.condition);
    w.advance(1_000); // at t0 + 5000 the build has outlived the no-progress timeout but is still producing
  }

  assert.equal(conditions[0], 'healthy');
  assert.deepEqual(conditions.slice(0, 5), ['healthy', 'healthy', 'healthy', 'healthy', 'healthy']);
  assert.ok(conditions.slice(5).every((c) => c === 'long_build'), `expected long_build after 5s, got ${conditions}`);

  assert.equal(w.state.runs['run-1'].lastCondition, 'long_build');
  assert.equal(w.state.runs['run-1'].retriesUsed, 0);
  assert.equal(w.state.runs['run-1'].backoff, null);
  assert.deepEqual(w.state.retryBudget, { limit: 4, used: 0, remaining: 4 });
  assert.equal(w.state.runs['run-1'].lastProgressAt, 1_000_000 + 7_000);

  const longBuildEvents = w.history.flatMap((h) => h.events).filter((e) => e.type === 'watchdog.long_build_acknowledged');
  assert.equal(longBuildEvents.length, 1);
  assert.equal(longBuildEvents[0].schema, EVENT_SCHEMA);
  assert.equal(w.history.flatMap((h) => h.events).some((e) => e.type === 'watchdog.condition_detected'), false);
  assert.equal(w.history.flatMap((h) => h.events).some((e) => e.type === 'watchdog.retry_scheduled'), false);
});

test('stall threshold uses actual progress, not heartbeat: retry, bounded backoff wait, then exhaustion', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 5_000,
    heartbeatTimeoutMs: 2_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
  });

  let r = w.observe({ progressTokens: 10, heartbeatAt: w.now, diffDigest: 'd0', toolCalls: 1 });
  assert.equal(r.decision.condition, 'healthy');

  w.advance(2_000);
  r = w.observe({ progressTokens: 10, heartbeatAt: w.now, toolCalls: 1 });
  assert.equal(r.decision.condition, 'healthy', 'fresh heartbeat + under timeout is healthy');

  w.advance(2_000); // +4s
  r = w.observe({ progressTokens: 10, heartbeatAt: w.now, toolCalls: 1 });
  assert.equal(r.decision.condition, 'healthy');
  assert.equal(r.decision.action, 'continue');

  w.advance(1_000); // exactly +5s since the last progress token
  r = w.observe({ progressTokens: 10, heartbeatAt: w.now, toolCalls: 1 });
  assert.equal(r.decision.condition, 'stalled');
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.severity, 'warning');
  assert.deepEqual(r.decision.backoff, { attempt: 1, delayMs: 1_000, nextRetryAt: w.now + 1_000, remainingMs: 1_000 });
  assert.equal(r.decision.checkpoint.recommended, true);
  assert.equal(r.decision.checkpoint.reason, 'stalled');
  assert.equal(r.decision.checkpoint.available, false);
  assert.equal(w.state.runs['run-1'].retriesUsed, 1);
  assert.deepEqual(w.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(r.events.map((e) => e.type), [
    'watchdog.condition_detected', 'watchdog.checkpoint_recommended', 'watchdog.retry_scheduled',
  ]);
  assert.equal(r.decision.circuits.provider.state, 'closed');
  assert.equal(r.decision.circuits.run.state, 'closed');

  w.advance(500); // still inside the backoff window
  r = w.observe({ progressTokens: 10, heartbeatAt: w.now, toolCalls: 1 });
  assert.equal(r.decision.action, 'wait');
  assert.equal(r.decision.backoff.remainingMs, 500);
  assert.equal(w.state.runs['run-1'].retriesUsed, 1, 'waiting must not consume another retry');
  assert.equal(w.state.retryBudget.used, 1);
  assert.ok(r.events.some((e) => e.type === 'watchdog.retry_waiting'));

  w.advance(500); // exactly the scheduled retry time
  r = w.observe({ progressTokens: 10, heartbeatAt: w.now, toolCalls: 1 });
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.backoff.attempt, 2);
  assert.equal(r.decision.backoff.delayMs, 2_000);
  assert.equal(w.state.retryBudget.remaining, 0);
  assert.ok(r.events.some((e) => e.type === 'watchdog.retry_scheduled'));

  w.advance(2_000); // retry time again, still stalled, retries and budget now exhausted
  r = w.observe({ progressTokens: 10, heartbeatAt: w.now, toolCalls: 1 });
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.severity, 'critical');
  assert.equal(r.decision.reason, 'checkpoint_missing');
  assert.equal(w.state.runs['run-1'].retriesUsed, 2);
  assert.equal(w.state.retryBudget.remaining, 0);
  assert.equal(r.decision.reassign.allowed, false);
  assert.ok(r.decision.reassign.blockedReasons.includes('checkpoint_missing'));
  assert.ok(r.decision.reassign.blockedReasons.includes('alternate_provider_required'));
  assert.ok(r.decision.reassign.blockedReasons.includes('global_retry_budget_exhausted'));
  assert.ok(r.events.some((e) => e.type === 'watchdog.escalated'));
  assert.equal(r.decision.diagnostics.evidence.retriesUsed, 2);
  assert.equal(r.decision.diagnostics.evidence.sinceProgressMs, 8_000);
  assert.equal(r.decision.diagnostics.retryBudget.remaining, 0);
  assert.equal(r.decision.diagnostics.evidence.sideEffectState, 'none');
});

test('a fresh heartbeat alone does not reset the stall timer; heartbeat loss is its own condition', () => {
  const w = makeWorld({ noProgressTimeoutMs: 5_000, heartbeatTimeoutMs: 3_000, maxRetriesPerRun: 0 });
  w.observe({ progressTokens: 1, heartbeatAt: w.now });
  w.advance(3_000);
  let r = w.observe({ progressTokens: 1, heartbeatAt: w.now - 4_000 }); // heartbeat is 4s old
  assert.equal(r.decision.condition, 'heartbeat_lost');
  assert.equal(r.decision.diagnostics.conditions.includes('heartbeat_lost'), true);
  assert.equal(r.decision.action, 'escalate'); // retries disabled in this fixture

  const w2 = makeWorld({ noProgressTimeoutMs: 2_000, heartbeatTimeoutMs: 10_000, maxRetriesPerRun: 0 });
  w2.observe({ progressTokens: 1, heartbeatAt: w2.now });
  w2.advance(1_000);
  r = w2.observe({ progressTokens: 1, heartbeatAt: w2.now });
  assert.equal(r.decision.condition, 'healthy');
  w2.advance(1_000);
  r = w2.observe({ progressTokens: 1, heartbeatAt: w2.now });
  assert.equal(r.decision.condition, 'stalled');
});

/* ------------------------------------------------------------------------- */
/* 2. Repeated identical diffs                                               */
/* ------------------------------------------------------------------------- */

test('repeated identical diffs trigger after tool activity, but progress on the same diff does not', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedDiffThreshold: 3,
    maxRetriesPerRun: 1,
  });

  let r = w.observe({
    diffDigest: 'sha:same', toolCalls: 1, progressTokens: 1,
    newToolCalls: [{ name: 'edit_file', argsDigest: 'a1' }],
  });
  assert.equal(r.decision.condition, 'healthy');

  w.advance(1_000);
  r = w.observe({
    diffDigest: 'sha:same', toolCalls: 2, progressTokens: 1,
    newToolCalls: [{ name: 'edit_file', argsDigest: 'a2' }],
  });
  assert.equal(r.decision.condition, 'healthy');
  assert.equal(w.state.runs['run-1'].sameDiffCount, 2);

  w.advance(1_000);
  r = w.observe({
    diffDigest: 'sha:same', toolCalls: 3, progressTokens: 1,
    newToolCalls: [{ name: 'edit_file', argsDigest: 'a3' }],
  });
  assert.equal(r.decision.condition, 'repeated_diff');
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.checkpoint.recommended, true);
  assert.ok(r.events.some((e) => e.type === 'watchdog.condition_detected'));
  assert.equal(w.state.runs['run-1'].retriesUsed, 1);
  assert.equal(w.state.retryBudget.used, 1);

  // Same digest, but actual progress advanced on each tick -> never repeated_diff.
  const w2 = makeWorld({
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedDiffThreshold: 3,
    maxRetriesPerRun: 1,
  });
  for (let i = 1; i <= 5; i += 1) {
    w2.advance(1_000);
    const res = w2.observe({
      diffDigest: 'sha:same', toolCalls: i, progressTokens: i,
      newToolCalls: [{ name: 'run_tests', argsDigest: `t${i}` }],
    });
    assert.notEqual(res.decision.condition, 'repeated_diff');
    assert.equal(res.decision.action, 'continue');
  }
  assert.equal(w2.state.runs['run-1'].retriesUsed, 0);

  // A changed digest + no tool activity does not accumulate a stuck-diff streak.
  const w3 = makeWorld({
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedDiffThreshold: 3,
    maxRetriesPerRun: 1,
  });
  w3.observe({ diffDigest: 'sha:one', toolCalls: 1, progressTokens: 1 });
  for (let i = 0; i < 4; i += 1) {
    w3.advance(1_000);
    w3.observe({ diffDigest: 'sha:one', toolCalls: 1, progressTokens: 1 }); // heartbeat only, no new work
  }
  assert.equal(w3.state.runs['run-1'].sameDiffCount, 1);
  assert.equal(w3.state.runs['run-1'].retriesUsed, 0);
});

/* ------------------------------------------------------------------------- */
/* 3. Repeated failures                                                      */
/* ------------------------------------------------------------------------- */

test('repeated identical failures trigger repeated_failure; a different signature resets the streak', () => {
  const basePolicy = {
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedFailureThreshold: 3,
    providerFailureThreshold: 10,
    runFailureThreshold: 10,
    maxRetriesPerRun: 1,
  };
  const w = makeWorld(basePolicy);

  let r = w.observe({ progressTokens: 1, failure: { signature: 'test:fail', kind: 'tests' } });
  assert.equal(r.decision.condition, 'healthy');
  assert.equal(w.state.runs['run-1'].consecutiveFailures, 1);

  w.advance(1_000);
  r = w.observe({ failure: { signature: 'test:fail', kind: 'tests' } });
  assert.equal(r.decision.condition, 'healthy');
  assert.equal(w.state.runs['run-1'].consecutiveFailures, 2);

  w.advance(1_000);
  r = w.observe({ failure: { signature: 'test:fail', kind: 'tests' } });
  assert.equal(r.decision.condition, 'repeated_failure');
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.diagnostics.evidence.consecutiveFailures, 3);
  assert.equal(r.decision.diagnostics.evidence.lastFailureSignature, 'test:fail');
  assert.equal(w.state.runs['run-1'].consecutiveFailures, 3);

  // A different signature resets the consecutive identical-failure count.
  const w2 = makeWorld(basePolicy);
  w2.observe({ progressTokens: 1, failure: { signature: 'A' } });
  w2.advance(1_000);
  w2.observe({ failure: { signature: 'B' } });
  assert.equal(w2.state.runs['run-1'].consecutiveFailures, 1);
  assert.equal(w2.state.runs['run-1'].lastFailureSignature, 'B');
  w2.advance(1_000);
  let rr = w2.observe({ failure: { signature: 'A' } });
  assert.equal(rr.decision.condition, 'healthy');
  assert.equal(w2.state.runs['run-1'].consecutiveFailures, 1);

  // failure:null and a real progress step both clear the streak.
  w2.advance(1_000);
  w2.observe({ failure: { signature: 'A' } });
  w2.advance(1_000);
  w2.observe({ failure: { signature: 'A' } });
  assert.equal(w2.state.runs['run-1'].consecutiveFailures, 3);
  w2.advance(1_000);
  rr = w2.observe({ failure: null });
  assert.equal(w2.state.runs['run-1'].consecutiveFailures, 0);
  assert.notEqual(rr.decision.condition, 'repeated_failure');

  w2.advance(1_000);
  w2.observe({ failure: { signature: 'A' } });
  w2.observe({ failure: { signature: 'A' } });
  assert.equal(w2.state.runs['run-1'].consecutiveFailures, 2);
  rr = w2.observe({ progressTokens: 5 });
  assert.equal(w2.state.runs['run-1'].consecutiveFailures, 0);
  assert.equal(rr.decision.condition, 'healthy');
});

/* ------------------------------------------------------------------------- */
/* 4. Runaway tool loops                                                     */
/* ------------------------------------------------------------------------- */

test('runaway tool loop: repeated identical calls or excessive call rate inside the window', () => {
  const quietPolicy = {
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedDiffThreshold: 1_000_000,
    repeatedFailureThreshold: 1_000_000,
    providerFailureThreshold: 1_000_000,
    runFailureThreshold: 1_000_000,
    toolLoopWindowMs: 10_000,
    maxToolCallsPerWindow: 100,
    maxIdenticalToolCalls: 3,
    tokenCap: 1_000_000,
  };

  // (a) the same call (name + args digest) three times in the window
  const w = makeWorld(quietPolicy);
  let r = w.observe({ progressTokens: 1, newToolCalls: [{ name: 'read_file', argsDigest: 'README.md' }] });
  assert.equal(r.decision.condition, 'healthy');
  w.advance(1_000);
  r = w.observe({ newToolCalls: [{ name: 'read_file', argsDigest: 'README.md' }] });
  assert.equal(r.decision.condition, 'healthy');
  w.advance(1_000);
  r = w.observe({ newToolCalls: [{ name: 'read_file', argsDigest: 'README.md' }] });
  assert.equal(r.decision.condition, 'runaway_tool_loop');
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.diagnostics.conditions[0], 'runaway_tool_loop');
  assert.equal(r.decision.diagnostics.evidence.identicalToolRepeatCount, 3);
  assert.equal(r.decision.diagnostics.evidence.toolWindowCount, 3);

  // (b) too many (distinct) calls in the window
  const w2 = makeWorld({ ...quietPolicy, maxToolCallsPerWindow: 5, maxIdenticalToolCalls: 100 });
  r = w2.observe({
    progressTokens: 1,
    newToolCalls: [
      { name: 'grep', argsDigest: 'x1' }, { name: 'grep', argsDigest: 'x2' }, { name: 'grep', argsDigest: 'x3' },
    ],
  });
  assert.equal(r.decision.condition, 'healthy');
  w2.advance(1_000);
  r = w2.observe({
    newToolCalls: [
      { name: 'grep', argsDigest: 'x4' }, { name: 'grep', argsDigest: 'x5' }, { name: 'grep', argsDigest: 'x6' },
    ],
  });
  assert.equal(r.decision.condition, 'runaway_tool_loop');
  assert.equal(r.decision.diagnostics.evidence.toolWindowCount, 6);

  // (c) calls outside the window are forgotten
  const w3 = makeWorld({ ...quietPolicy, maxToolCallsPerWindow: 4, maxIdenticalToolCalls: 100 });
  w3.observe({
    progressTokens: 1,
    newToolCalls: [{ name: 'grep', argsDigest: 'y1' }, { name: 'grep', argsDigest: 'y2' }, { name: 'grep', argsDigest: 'y3' }],
  });
  w3.advance(10_001);
  r = w3.observe({
    newToolCalls: [{ name: 'grep', argsDigest: 'y4' }, { name: 'grep', argsDigest: 'y5' }, { name: 'grep', argsDigest: 'y6' }],
  });
  assert.equal(r.decision.condition, 'healthy', 'old calls outside toolLoopWindowMs must not count');
  assert.equal(r.decision.diagnostics.evidence.toolWindowCount, 3);
});

/* ------------------------------------------------------------------------- */
/* 5. Token cap                                                              */
/* ------------------------------------------------------------------------- */

test('excessive token use warns at the ratio then escalates at the cap without consuming retry budget', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    tokenCap: 1_000,
    tokenWarnRatio: 0.8,
  });

  let r = w.observe({ progressTokens: 1, tokensUsed: 700 });
  assert.equal(r.decision.action, 'continue');
  assert.equal(r.decision.severity, 'info');
  assert.equal(r.decision.checkpoint.recommended, false);

  w.advance(1_000);
  r = w.observe({ tokensUsed: 800 });
  assert.equal(r.decision.action, 'continue');
  assert.equal(r.decision.severity, 'warning');
  assert.equal(r.decision.checkpoint.recommended, true);
  assert.equal(r.decision.checkpoint.reason, 'token_warning');
  assert.ok(r.events.some((e) => e.type === 'watchdog.checkpoint_recommended'));

  w.advance(1_000);
  r = w.observe({ tokensUsed: 1_000, checkpoint: { id: 'ck-token' }, alternateProvider: 'provider-b' });
  assert.equal(r.decision.condition, 'token_cap_exceeded');
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.reason, 'token_cap_exceeded');
  assert.equal(r.decision.severity, 'critical');
  assert.equal(r.decision.checkpoint.recommended, true);
  assert.equal(r.decision.checkpoint.reason, 'token_cap_exceeded');
  assert.equal(r.decision.reassign, null, 'token caps are terminal for automatic retry/reassignment');
  assert.equal(w.state.runs['run-1'].retriesUsed, 0);
  assert.deepEqual(w.state.retryBudget, { limit: 4, used: 0, remaining: 4 });
  assert.ok(r.decision.diagnostics.guidance.includes('stop_further_provider_calls_for_this_run'));
  assert.ok(r.decision.diagnostics.guidance.includes('escalate_to_owner'));
  assert.ok(r.events.some((e) => e.type === 'watchdog.escalated'));

  w.advance(1_000);
  r = w.observe({ tokensUsed: 1_500 });
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.condition, 'token_cap_exceeded');
  assert.equal(w.state.runs['run-1'].retriesUsed, 0);
  assert.deepEqual(w.state.retryBudget, { limit: 4, used: 0, remaining: 4 });
});

/* ------------------------------------------------------------------------- */
/* 6. Bounded backoff, safe reassignment, limits                             */
/* ------------------------------------------------------------------------- */

test('boundedBackoffMs is deterministic and capped; policy validation rejects typos', () => {
  const policy = { baseBackoffMs: 100, backoffFactor: 3, maxBackoffMs: 250 };
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((attempt) => boundedBackoffMs(attempt, policy)),
    [100, 250, 250, 250, 250],
  );
  assert.equal(boundedBackoffMs(1), DEFAULT_WATCHDOG_POLICY.baseBackoffMs);
  assert.equal(boundedBackoffMs(100), DEFAULT_WATCHDOG_POLICY.maxBackoffMs);
  assert.throws(() => boundedBackoffMs(0), (err) => err.code === 'watchdog/invalid-backoff');
  assert.throws(() => boundedBackoffMs(1.5), (err) => err.code === 'watchdog/invalid-backoff');
  assert.throws(() => normalizeWatchdogPolicy({ typoMs: 10 }), (err) => err.code === 'watchdog/invalid-policy');
  assert.throws(() => normalizeWatchdogPolicy({ heartbeatTimeoutMs: 0 }), (err) => err.code === 'watchdog/invalid-policy');
  assert.throws(
    () => normalizeWatchdogPolicy({ baseBackoffMs: 1_000, maxBackoffMs: 500 }),
    (err) => err.code === 'watchdog/invalid-policy',
  );
  assert.throws(
    () => normalizeWatchdogPolicy({ backoffFactor: 0.5 }),
    (err) => err.code === 'watchdog/invalid-policy',
  );
});

test('a confirmed checkpoint and safe side effects allow exactly one reassignment, then escalation', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 1_000,
    heartbeatTimeoutMs: 1_000_000,
    baseBackoffMs: 100,
    backoffFactor: 2,
    maxBackoffMs: 150,
    maxRetriesPerRun: 2,
    globalRetryBudget: 10,
    maxReassignments: 1,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  });

  w.observe({ progressTokens: 1 });
  w.advance(1_000);
  let r = w.observe({});
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.backoff.delayMs, 100);
  w.advance(100);
  r = w.observe({});
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.backoff.attempt, 2);
  assert.equal(r.decision.backoff.delayMs, 150, 'backoff is capped at maxBackoffMs');

  w.advance(150);
  r = w.observe({});
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.reason, 'checkpoint_missing');
  assert.equal(w.state.runs['run-1'].retriesUsed, 2);
  assert.equal(w.state.runs['run-1'].reassignmentsUsed, 0);

  w.advance(1_000);
  r = w.observe({ checkpoint: { id: 'ck-1' }, alternateProvider: 'provider-b', sideEffectState: 'none' });
  assert.equal(r.decision.action, 'reassign');
  assert.equal(r.decision.reason, 'safe_reassignment');
  assert.equal(r.decision.provider, 'provider-b');
  assert.equal(r.decision.reassign.allowed, true);
  assert.equal(r.decision.reassign.fromProvider, 'provider-a');
  assert.equal(r.decision.reassign.toProvider, 'provider-b');
  assert.equal(r.decision.reassign.checkpointId, 'ck-1');
  assert.equal(r.decision.reassign.invalidatePreviousWorker, true);
  assert.equal(r.decision.reassign.ownershipEpoch, 2);
  assert.equal(w.state.runs['run-1'].ownershipEpoch, 2);
  assert.equal(w.state.runs['run-1'].reassignmentsUsed, 1);
  assert.equal(w.state.retryBudget.used, 3, '2 retries + 1 reassignment consume the shared budget');
  assert.ok(w.state.providers['provider-b']);
  assert.ok(r.events.some((e) => e.type === 'watchdog.reassign_requested'));

  w.advance(1_000);
  r = w.observe({}); // run now reports provider-b implicitly
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.reason, 'reassign_limit_reached');
  assert.equal(r.decision.reassign.allowed, false);
  assert.ok(r.decision.reassign.blockedReasons.includes('reassign_limit_reached'));
  assert.equal(w.state.runs['run-1'].reassignmentsUsed, 1);
  assert.equal(w.state.runs['run-1'].retriesUsed, 2);
  assert.equal(w.state.retryBudget.used, 3);
});

test('reassignment can be withheld by policy, a missing alternate provider, or an open alternate circuit', () => {
  const policy = {
    noProgressTimeoutMs: 1_000,
    heartbeatTimeoutMs: 1_000_000,
    maxRetriesPerRun: 0,
    maxReassignments: 1,
    globalRetryBudget: 10,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  };

  const w = makeWorld(policy);
  w.observe({ progressTokens: 1, checkpoint: { id: 'ck' }, alternateProvider: 'provider-b', reassignAllowed: false });
  w.advance(1_000);
  let r = w.observe({});
  assert.equal(r.decision.action, 'escalate');
  assert.ok(r.decision.reassign.blockedReasons.includes('reassignment_not_allowed'));
  assert.equal(w.state.runs['run-1'].retriesUsed, 0);

  // same provider as alternate is not a reassignment
  const w2 = makeWorld(policy);
  w2.observe({ progressTokens: 1, checkpoint: { id: 'ck' }, alternateProvider: 'provider-a' });
  w2.advance(1_000);
  r = w2.observe({});
  assert.equal(r.decision.action, 'escalate');
  assert.ok(r.decision.reassign.blockedReasons.includes('alternate_provider_required'));

  // alternate provider circuit open -> blocked (trip provider-b's breaker from another run)
  const w3 = makeWorld({ ...policy, providerFailureThreshold: 2, providerCooldownMs: 60_000 });
  w3.observe({ runId: 'other', provider: 'provider-b', progressTokens: 1 });
  w3.observe({ runId: 'other', provider: 'provider-b', failure: { signature: 'prov-down-1' } });
  let other = w3.observe({ runId: 'other', provider: 'provider-b', failure: { signature: 'prov-down-2' } });
  assert.equal(other.decision.circuits.provider.state, 'open');
  w3.observe({ progressTokens: 1, checkpoint: { id: 'ck' }, alternateProvider: 'provider-b' });
  w3.advance(1_000);
  r = w3.observe({});
  assert.equal(r.decision.action, 'escalate');
  assert.ok(r.decision.reassign.blockedReasons.includes('alternate_provider_circuit_open'));
});

test('the global retry budget is shared across runs and blocks retries and reassignments when exhausted', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 1_000,
    heartbeatTimeoutMs: 1_000_000,
    maxRetriesPerRun: 10,
    globalRetryBudget: 2,
    baseBackoffMs: 100,
    maxBackoffMs: 100,
    maxReassignments: 1,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  });

  w.observe({ runId: 'run-1', provider: 'provider-a', progressTokens: 1 });
  w.observe({ runId: 'run-2', provider: 'provider-b', progressTokens: 1 });
  w.advance(1_000);

  let r1 = w.observe({ runId: 'run-1' });
  assert.equal(r1.decision.action, 'retry');
  assert.deepEqual(w.state.retryBudget, { limit: 2, used: 1, remaining: 1 });

  let r2 = w.observe({ runId: 'run-2' });
  assert.equal(r2.decision.action, 'retry');
  assert.deepEqual(w.state.retryBudget, { limit: 2, used: 2, remaining: 0 });

  w.advance(100);
  r1 = w.observe({ runId: 'run-1', checkpoint: { id: 'ck-1' }, alternateProvider: 'provider-c' });
  assert.equal(r1.decision.action, 'escalate');
  assert.equal(r1.decision.reason, 'global_retry_budget_exhausted');
  assert.equal(r1.decision.reassign.allowed, false);
  assert.ok(r1.decision.reassign.blockedReasons.includes('global_retry_budget_exhausted'));
  assert.equal(w.state.runs['run-1'].retriesUsed, 1);

  r2 = w.observe({ runId: 'run-2', checkpoint: { id: 'ck-2' }, alternateProvider: 'provider-c' });
  assert.equal(r2.decision.action, 'escalate');
  assert.equal(r2.decision.reason, 'global_retry_budget_exhausted');
  assert.deepEqual(w.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(w.state.runs['run-2'].retriesUsed, 1);
});

/* ------------------------------------------------------------------------- */
/* 7. Per-provider and per-run circuit breakers                              */
/* ------------------------------------------------------------------------- */

test('provider circuit opens at the failure threshold, blocks retries, probes half-open, closes on success', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedFailureThreshold: 2,
    providerFailureThreshold: 3,
    providerCooldownMs: 10_000,
    runFailureThreshold: 4,
    runCooldownMs: 20_000,
    maxRetriesPerRun: 5,
    globalRetryBudget: 50,
    baseBackoffMs: 100,
    maxBackoffMs: 100,
  });

  w.observe({ progressTokens: 1 });
  let r = w.observe({ failure: { signature: 's1' } });
  assert.equal(w.state.providers['provider-a'].failures, 1);
  assert.equal(r.decision.condition, 'healthy');

  w.advance(100);
  r = w.observe({ failure: { signature: 's1' } });
  assert.equal(r.decision.condition, 'repeated_failure');
  assert.equal(r.decision.action, 'retry');
  assert.equal(w.state.providers['provider-a'].failures, 2);
  assert.equal(w.state.runs['run-1'].breaker.failures, 2);

  w.advance(100); // retry time: the provider fails again -> breaker opens
  r = w.observe({ failure: { signature: 's1' } });
  assert.equal(w.state.providers['provider-a'].failures, 3);
  assert.equal(w.state.providers['provider-a'].openedAt, w.now);
  assert.equal(r.decision.condition, 'repeated_failure');
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.circuits.provider.state, 'open');
  assert.equal(r.decision.circuits.provider.allowRequest, false);
  assert.equal(r.decision.circuits.provider.retryAfterMs, 10_000);
  assert.equal(r.decision.diagnostics.circuitsBeforeRecovery.provider.state, 'open');
  assert.ok(r.events.some((e) => e.type === 'watchdog.circuit_opened' && e.data.circuit === 'provider'));
  assert.equal(w.state.runs['run-1'].retriesUsed, 1, 'an open provider circuit blocks the next retry');
  assert.equal(w.state.retryBudget.used, 1);

  w.advance(1_000); // still inside the cooldown; no new failure is reported
  r = w.observe({});
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.circuits.provider.state, 'open');
  assert.equal(r.decision.circuits.provider.retryAfterMs, 9_000);
  assert.equal(w.state.runs['run-1'].retriesUsed, 1);

  w.advance(9_000); // exactly openedAt + cooldownMs -> half-open probe allowed
  r = w.observe({});
  assert.equal(r.decision.condition, 'repeated_failure');
  assert.equal(r.decision.circuits.provider.state, 'half_open');
  assert.equal(r.decision.circuits.provider.probe, true);
  assert.equal(r.decision.action, 'retry');
  assert.equal(r.decision.reason, 'retry_probe_after_half_open');
  assert.equal(w.state.runs['run-1'].retriesUsed, 2);
  assert.equal(r.decision.backoff.attempt, 2);

  w.advance(100);
  r = w.observe({ success: true, progressTokens: 2 });
  assert.equal(r.decision.condition, 'healthy');
  assert.equal(r.decision.action, 'continue');
  assert.equal(r.decision.circuits.provider.state, 'closed');
  assert.equal(r.decision.circuits.provider.failures, 0);
  assert.equal(r.decision.circuits.run.state, 'closed');
  assert.equal(w.state.providers['provider-a'].openedAt, null);
  assert.equal(w.state.runs['run-1'].consecutiveFailures, 0);
  assert.ok(r.events.some((e) => e.type === 'watchdog.circuit_closed' && e.data.circuit === 'provider'));
  assert.deepEqual(w.state.retryBudget, { limit: 50, used: 2, remaining: 48 });
});

test('a run circuit opens after repeated failures and blocks retry even when the provider is healthy', () => {
  const w = makeWorld({
    noProgressTimeoutMs: 1_000_000,
    heartbeatTimeoutMs: 1_000_000,
    repeatedFailureThreshold: 2,
    providerFailureThreshold: 100,
    runFailureThreshold: 3,
    runCooldownMs: 20_000,
    maxRetriesPerRun: 5,
    globalRetryBudget: 50,
    baseBackoffMs: 100,
    maxBackoffMs: 100,
  });

  w.observe({ progressTokens: 1 });
  w.advance(100);
  let r = w.observe({ failure: { signature: 'same' } });
  assert.equal(r.decision.condition, 'healthy');
  w.advance(100);
  r = w.observe({ failure: { signature: 'same' } });
  assert.equal(r.decision.condition, 'repeated_failure');
  assert.equal(r.decision.action, 'retry');
  assert.equal(w.state.runs['run-1'].breaker.failures, 2);

  w.advance(100);
  r = w.observe({ failure: { signature: 'same' } });
  assert.equal(w.state.runs['run-1'].breaker.failures, 3);
  assert.equal(w.state.runs['run-1'].breaker.openedAt, w.now);
  assert.equal(r.decision.circuits.run.state, 'open');
  assert.equal(r.decision.circuits.provider.state, 'closed');
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.reason, 'run_circuit_open');
  assert.ok(r.decision.reassign.blockedReasons.includes('run_circuit_open'));
  assert.ok(r.events.some((e) => e.type === 'watchdog.circuit_opened' && e.data.circuit === 'run'));
  assert.equal(w.state.runs['run-1'].retriesUsed, 1);
});

/* ------------------------------------------------------------------------- */
/* 8. Side-effect safety                                                     */
/* ------------------------------------------------------------------------- */

test('no retry or reassignment while external side effects are in flight, uncertain or quarantined', () => {
  for (const unsafe of ['in_flight', 'uncertain', 'quarantined']) {
    const w = makeWorld({
      noProgressTimeoutMs: 1_000,
      heartbeatTimeoutMs: 1_000_000,
      maxRetriesPerRun: 0,
      baseBackoffMs: 100,
      maxBackoffMs: 100,
      maxReassignments: 1,
      globalRetryBudget: 10,
      providerFailureThreshold: 100,
      runFailureThreshold: 100,
    });
    w.observe({
      progressTokens: 1,
      checkpoint: { id: 'ck-1' },
      alternateProvider: 'provider-b',
      sideEffectState: 'none',
    });
    w.advance(1_000);
    let r = w.observe({ sideEffectState: unsafe });
    assert.equal(r.decision.condition, 'stalled');
    assert.equal(r.decision.action, 'escalate');
    assert.equal(r.decision.reason, `side_effect_${unsafe}`);
    assert.equal(r.decision.reassign.allowed, false);
    assert.ok(r.decision.reassign.blockedReasons.includes(`side_effect_${unsafe}`));
    assert.equal(r.decision.checkpoint.recommended, true);
    assert.equal(w.state.runs['run-1'].retriesUsed, 0);
    assert.deepEqual(w.state.retryBudget, { limit: 10, used: 0, remaining: 10 });
    assert.ok(r.decision.diagnostics.guidance.includes('do_not_retry_or_reassign_until_side_effects_are_reconciled'));
    assert.ok(r.decision.diagnostics.guidance.includes('inspect_remote_state'));

    // Reconciled is the only state after which a safe reassignment becomes possible.
    w.advance(1_000);
    r = w.observe({ sideEffectState: 'reconciled' });
    assert.equal(r.decision.action, 'reassign');
    assert.equal(r.decision.reason, 'safe_reassignment');
    assert.equal(r.decision.reassign.fromProvider, 'provider-a');
    assert.equal(r.decision.reassign.toProvider, 'provider-b');
    assert.equal(w.state.runs['run-1'].ownershipEpoch, 2);
    assert.equal(w.state.retryBudget.used, 1);
  }

  // Even with retries still available, an unsafe side-effect state skips retry entirely.
  const w = makeWorld({
    noProgressTimeoutMs: 1_000,
    heartbeatTimeoutMs: 1_000_000,
    maxRetriesPerRun: 3,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  });
  w.observe({ progressTokens: 1, checkpoint: { id: 'ck-1' }, alternateProvider: 'provider-b' });
  w.advance(1_000);
  const r = w.observe({ sideEffectState: 'uncertain' });
  assert.equal(r.decision.action, 'escalate');
  assert.equal(r.decision.reason, 'side_effect_uncertain');
  assert.equal(w.state.runs['run-1'].retriesUsed, 0);
  assert.deepEqual(w.state.retryBudget, { limit: 4, used: 0, remaining: 4 });
});

/* ------------------------------------------------------------------------- */
/* 9. Serialization / idempotency                                            */
/* ------------------------------------------------------------------------- */

test('state serialization is stable and replayed decisions are idempotent across rehydration', () => {
  const policy = {
    noProgressTimeoutMs: 1_000,
    heartbeatTimeoutMs: 1_000_000,
    baseBackoffMs: 100,
    maxBackoffMs: 150,
    maxRetriesPerRun: 1,
    globalRetryBudget: 5,
  };
  const w = makeWorld(policy);
  const first = w.observe({
    progressTokens: 1, diffDigest: 'd:1', toolCalls: 1, tokensUsed: 10, heartbeatAt: w.now,
  });
  assert.equal(first.decision.condition, 'healthy');
  w.advance(1_000);
  const second = w.observe({
    diffDigest: 'd:1', toolCalls: 2, tokensUsed: 20, heartbeatAt: w.now,
    newToolCalls: [{ name: 'edit', argsDigest: 'x' }],
  });
  assert.equal(second.decision.condition, 'stalled');
  assert.equal(second.decision.action, 'retry');

  const snapshot = serializeWatchdogState(w.state);
  assert.equal(snapshot, serializeWatchdogState(deserializeWatchdogState(snapshot)));
  assert.equal(serializeWatchdogState(w.state), serializeWatchdogState(JSON.parse(snapshot)));
  assert.equal(JSON.parse(snapshot).schema, STATE_SCHEMA);
  assert.equal(second.decision.schema, DECISION_SCHEMA);
  for (const event of [...first.events, ...second.events]) {
    assert.equal(event.schema, EVENT_SCHEMA);
    assert.equal(event.runId, 'run-1');
    assert.equal(typeof event.type, 'string');
    assert.equal(typeof event.at, 'number');
    assert.equal(typeof event.seq, 'number');
  }

  // Replaying the exact last observation returns the same decision/state and emits nothing new.
  const replay = applyWatchdogObservation(w.state, second.observation);
  assert.equal(replay.state, w.state);
  assert.equal(serializeWatchdogState(replay.state), snapshot);
  assert.deepEqual(replay.decision, second.decision);
  assert.equal(serializeWatchdogDecision(replay.decision), serializeWatchdogDecision(second.decision));
  assert.deepEqual(replay.events, []);

  // Rehydrated state replays the same observation identically.
  const rehydrated = deserializeWatchdogState(snapshot);
  const replay2 = applyWatchdogObservation(rehydrated, second.observation);
  assert.deepEqual(replay2.decision, second.decision);
  assert.equal(serializeWatchdogState(replay2.state), snapshot);
  assert.deepEqual(replay2.events, []);

  // A stale (older seq) observation is ignored without touching state.
  const stale = applyWatchdogObservation(w.state, {
    seq: 1, at: second.observation.at - 500, runId: 'run-1', progressTokens: 1,
  });
  assert.equal(stale.state, w.state);
  assert.equal(stale.decision.action, 'ignore');
  assert.equal(stale.decision.reason, 'stale_observation');
  assert.deepEqual(stale.events, []);
  assert.equal(serializeWatchdogState(stale.state), snapshot);
  assert.equal(stale.decision.diagnostics.lastSeq, 2);

  // Reusing an observation seq with different content is rejected, not silently applied.
  assert.throws(
    () => applyWatchdogObservation(w.state, { ...second.observation, progressTokens: 99 }),
    (err) => err.code === 'watchdog/seq-conflict',
  );
  assert.equal(serializeWatchdogState(w.state), snapshot);

  // Observation key order does not influence the serialized state or decision.
  const obsA = {
    seq: 1, at: 5_000, runId: 'run-1', provider: 'provider-a',
    progressTokens: 1, diffDigest: 'd:1', toolCalls: 1,
  };
  const obsB = {
    toolCalls: 1, diffDigest: 'd:1', progressTokens: 1,
    provider: 'provider-a', runId: 'run-1', at: 5_000, seq: 1,
  };
  const ra = applyWatchdogObservation(createWatchdogState(policy), obsA);
  const rb = applyWatchdogObservation(createWatchdogState(policy), obsB);
  assert.equal(serializeWatchdogState(ra.state), serializeWatchdogState(rb.state));
  assert.equal(serializeWatchdogDecision(ra.decision), serializeWatchdogDecision(rb.decision));
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');

  // A full scenario driven through cloned states stays byte-identical.
  const clone = () => deserializeWatchdogState(serializeWatchdogState(w.state));
  assert.equal(serializeWatchdogState(clone()), snapshot);
});

/* ------------------------------------------------------------------------- */
/* 10. Validation, clock injection and the stateful facade                   */
/* ------------------------------------------------------------------------- */

test('validation errors, clock regression, counter regression and the RunWatchdog facade', () => {
  assert.throws(() => createWatchdogState({ maxRetriesPerRun: -1 }), (err) => err.code === 'watchdog/invalid-policy');
  assert.throws(() => createWatchdogState({ tokenWarnRatio: 2 }), (err) => err.code === 'watchdog/invalid-policy');
  assert.throws(() => createWatchdogState({ globalRetryBudget: 1.5 }), (err) => err.code === 'watchdog/invalid-policy');

  const empty = createWatchdogState();
  assert.throws(
    () => applyWatchdogObservation(empty, { seq: 1, at: 1, runId: 'x' }),
    (err) => err.code === 'watchdog/invalid-observation',
  );
  assert.throws(
    () => applyWatchdogObservation(createWatchdogState(), { seq: 0, at: 1, runId: 'x', provider: 'p' }),
    (err) => err.code === 'watchdog/invalid-observation',
  );
  assert.throws(
    () => deserializeWatchdogState('{"schema":"nope"}'),
    (err) => err.code === 'watchdog/invalid-state',
  );
  const corrupted = JSON.parse(serializeWatchdogState(createWatchdogState()));
  corrupted.retryBudget.remaining = 123;
  assert.throws(() => deserializeWatchdogState(corrupted), (err) => err.code === 'watchdog/invalid-state');

  const wd = new RunWatchdog({ noProgressTimeoutMs: 500, heartbeatTimeoutMs: 1_000_000 });
  const res = wd.observe({ seq: 1, at: 100, runId: 'r', provider: 'p', progressTokens: 2 });
  assert.equal(res.decision.condition, 'healthy');

  assert.throws(
    () => wd.observe({ seq: 2, at: 50, runId: 'r', progressTokens: 2 }),
    (err) => err.code === 'watchdog/clock-regression',
  );
  assert.throws(
    () => wd.observe({ seq: 2, at: 200, runId: 'r', provider: 'someone-else' }),
    (err) => err.code === 'watchdog/provider-mismatch',
  );
  assert.throws(
    () => wd.observe({ seq: 2, at: 200, runId: 'r', progressTokens: 1 }),
    (err) => err.code === 'watchdog/counter-regression',
  );
  assert.throws(
    () => wd.observe({ seq: 2, at: 200, runId: 'r', sideEffectState: 'maybe' }),
    (err) => err.code === 'watchdog/invalid-observation',
  );
  assert.equal(wd.state.runs.r.lastSeq, 1, 'a failed observation must not advance the state');

  const restored = RunWatchdog.restore(wd.serialize());
  assert.equal(restored.serialize(), wd.serialize());
  const next = { seq: 2, at: 700, runId: 'r', progressTokens: 2 };
  const a = wd.observe(next);
  const b = restored.observe(next);
  assert.equal(a.decision.action, 'retry');
  assert.equal(a.decision.condition, 'stalled');
  assert.equal(serializeWatchdogDecision(a.decision), serializeWatchdogDecision(b.decision));
  assert.equal(serializeWatchdogState(a.state), serializeWatchdogState(b.state));

  // Exported vocabularies are stable and frozen.
  assert.equal(Object.isFrozen(CONDITION_PRIORITY), true);
  assert.equal(Object.isFrozen(SIDE_EFFECT_STATES), true);
  assert.equal(Object.isFrozen(DEFAULT_WATCHDOG_POLICY), true);
  assert.ok(SIDE_EFFECT_STATES.includes('quarantined'));
});

test('module source stays pure: no wall clock, randomness, timers, fs, network or process signals', () => {
  const source = readFileSync(new URL('../src/runWatchdog.js', import.meta.url), 'utf8');
  for (const token of [
    'Date.now', 'new Date', 'Math.random', 'setTimeout', 'setInterval',
    'node:fs', 'node:net', 'node:http', 'node:child_process', 'fetch(', 'process.kill', 'process.exit',
  ]) {
    assert.equal(source.includes(token), false, `runWatchdog.js must not reference ${token}`);
  }
});

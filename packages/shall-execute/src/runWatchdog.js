/**
 * V7 B4 — Run watchdog: a pure, deterministic state machine for active runs.
 *
 * The watchdog observes heartbeat, actual progress tokens, diff digest, tool
 * calls and token usage. It classifies:
 *
 *   - healthy / long_build  (a long but progressing build is NOT a stall)
 *   - stalled               (no progress token for `noProgressTimeoutMs`)
 *   - heartbeat_lost        (no heartbeat for `heartbeatTimeoutMs`)
 *   - repeated_diff         (the same non-empty diff digest after tool activity)
 *   - repeated_failure      (the same failure signature `repeatedFailureThreshold` times)
 *   - non_retryable_failure (a failure classified `retryable: false`)
 *   - runaway_tool_loop     (too many calls, or repeated identical calls, in a window)
 *   - token_cap_exceeded    (tokensUsed >= tokenCap)
 *
 * It returns structured decisions and events only. Nothing here reads a clock,
 * uses randomness, touches the filesystem/network, sends a signal, dispatches a
 * retry or mutates external state. Every timestamp comes from `observation.at`.
 *
 * Safety invariants:
 *   - The watchdog never emits a "kill" action.
 *   - Automatic retry/reassignment is withheld while `sideEffectState` is
 *     `in_flight`, `uncertain` or `quarantined` (not safe to duplicate work).
 *   - A failure classified `retryable: false` is terminal for automatic
 *     retry: no retry is scheduled even below the repeated-failure threshold.
 *     When the classifier also sets `handoffRecommended: true`, the watchdog
 *     immediately evaluates its usual safe-reassignment gates (checkpoint,
 *     alternate provider, budget, circuits); if they do not pass it escalates
 *     with reason `handoff_recommended`. Without a handoff recommendation it
 *     escalates with reason `non_retryable_failure`.
 *   - A reassignment additionally requires a confirmed checkpoint, a distinct
 *     alternate provider whose circuit is not open, safe side-effect state,
 *     an unused reassignment slot and remaining global retry budget.
 *   - Every retry and every reassignment consumes one unit of the shared
 *     `retryBudget`; once exhausted nothing is retried automatically.
 *   - Per-provider and per-run circuits gate automatic recovery. They never
 *     stop an actively progressing run by themselves.
 *   - Observations are idempotent by `seq`: replaying the exact last
 *     observation returns the original decision and emits no new events.
 *   - State is JSON-serializable and deterministically serialized (sorted keys).
 */

export const STATE_SCHEMA = 'shall.watchdog.state.v1';
export const DECISION_SCHEMA = 'shall.watchdog.decision.v1';
export const EVENT_SCHEMA = 'shall.watchdog.event.v1';

/** Adverse conditions, highest priority first. */
export const CONDITION_PRIORITY = Object.freeze([
  'token_cap_exceeded',
  'non_retryable_failure',
  'heartbeat_lost',
  'runaway_tool_loop',
  'repeated_failure',
  'stalled',
  'repeated_diff',
]);

export const SIDE_EFFECT_STATES = Object.freeze([
  'none',
  'in_flight',
  'uncertain',
  'quarantined',
  'reconciled',
]);

/** Side-effect states in which automatic retry/reassignment may duplicate work. */
export const SAFE_RECOVERY_SIDE_EFFECT_STATES = Object.freeze(['none', 'reconciled']);

export const CIRCUIT_STATES = Object.freeze(['closed', 'open', 'half_open']);

export const DEFAULT_WATCHDOG_POLICY = Object.freeze({
  heartbeatTimeoutMs: 60_000,
  noProgressTimeoutMs: 300_000,
  repeatedDiffThreshold: 3,
  repeatedFailureThreshold: 3,
  toolLoopWindowMs: 60_000,
  maxToolCallsPerWindow: 30,
  maxIdenticalToolCalls: 3,
  tokenCap: 200_000,
  tokenWarnRatio: 0.8,
  baseBackoffMs: 1_000,
  backoffFactor: 2,
  maxBackoffMs: 60_000,
  maxRetriesPerRun: 2,
  maxReassignments: 1,
  globalRetryBudget: 4,
  providerFailureThreshold: 4,
  providerCooldownMs: 60_000,
  runFailureThreshold: 5,
  runCooldownMs: 120_000,
});

const DEFAULT_POLICY = DEFAULT_WATCHDOG_POLICY;

function fail(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  throw error;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertInteger(value, { min }, name, code = 'watchdog/invalid-policy') {
  if (!Number.isInteger(value) || value < min) {
    fail(code, `${name} must be an integer >= ${min}`);
  }
}

function assertNonNegativeNumber(value, name, code = 'watchdog/invalid-policy') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail(code, `${name} must be a finite number >= 0`);
  }
}

function assertNonEmptyString(value, name, code = 'watchdog/invalid-observation') {
  if (typeof value !== 'string' || value.length === 0) {
    fail(code, `${name} must be a non-empty string`);
  }
}

/**
 * Validate + normalize a partial policy. Unknown keys are rejected so a typo
 * cannot silently fall back to a default timeout.
 */
export function normalizeWatchdogPolicy(overrides = {}) {
  if (overrides === null || overrides === undefined) overrides = {};
  if (!isPlainObject(overrides)) fail('watchdog/invalid-policy', 'policy overrides must be an object');

  for (const key of Object.keys(overrides)) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_POLICY, key)) {
      fail('watchdog/invalid-policy', `unknown policy key "${key}"`);
    }
  }

  const p = { ...DEFAULT_POLICY, ...overrides };
  for (const key of [
    'heartbeatTimeoutMs', 'noProgressTimeoutMs', 'toolLoopWindowMs', 'tokenCap',
    'baseBackoffMs', 'maxBackoffMs', 'repeatedDiffThreshold', 'repeatedFailureThreshold',
    'maxToolCallsPerWindow', 'maxIdenticalToolCalls', 'providerFailureThreshold',
    'runFailureThreshold',
  ]) assertInteger(p[key], { min: 1 }, key);

  assertInteger(p.maxRetriesPerRun, { min: 0 }, 'maxRetriesPerRun');
  assertInteger(p.maxReassignments, { min: 0 }, 'maxReassignments');
  assertInteger(p.globalRetryBudget, { min: 0 }, 'globalRetryBudget');
  assertInteger(p.providerCooldownMs, { min: 0 }, 'providerCooldownMs');
  assertInteger(p.runCooldownMs, { min: 0 }, 'runCooldownMs');

  if (typeof p.backoffFactor !== 'number' || !Number.isFinite(p.backoffFactor) || p.backoffFactor < 1) {
    fail('watchdog/invalid-policy', 'backoffFactor must be a finite number >= 1');
  }
  if (p.maxBackoffMs < p.baseBackoffMs) {
    fail('watchdog/invalid-policy', 'maxBackoffMs must be >= baseBackoffMs');
  }
  if (typeof p.tokenWarnRatio !== 'number' || !Number.isFinite(p.tokenWarnRatio) || p.tokenWarnRatio <= 0 || p.tokenWarnRatio > 1) {
    fail('watchdog/invalid-policy', 'tokenWarnRatio must be a finite number in (0, 1]');
  }

  return {
    heartbeatTimeoutMs: p.heartbeatTimeoutMs,
    noProgressTimeoutMs: p.noProgressTimeoutMs,
    repeatedDiffThreshold: p.repeatedDiffThreshold,
    repeatedFailureThreshold: p.repeatedFailureThreshold,
    toolLoopWindowMs: p.toolLoopWindowMs,
    maxToolCallsPerWindow: p.maxToolCallsPerWindow,
    maxIdenticalToolCalls: p.maxIdenticalToolCalls,
    tokenCap: p.tokenCap,
    tokenWarnRatio: p.tokenWarnRatio,
    baseBackoffMs: p.baseBackoffMs,
    backoffFactor: p.backoffFactor,
    maxBackoffMs: p.maxBackoffMs,
    maxRetriesPerRun: p.maxRetriesPerRun,
    maxReassignments: p.maxReassignments,
    globalRetryBudget: p.globalRetryBudget,
    providerFailureThreshold: p.providerFailureThreshold,
    providerCooldownMs: p.providerCooldownMs,
    runFailureThreshold: p.runFailureThreshold,
    runCooldownMs: p.runCooldownMs,
  };
}

/**
 * Deterministic, bounded exponential backoff. `attempt` is 1-based:
 * attempt 1 -> baseBackoffMs, attempt 2 -> base * factor, capped at maxBackoffMs.
 * No jitter and no randomness.
 */
export function boundedBackoffMs(attempt, policyOverrides = {}) {
  if (!Number.isInteger(attempt) || attempt < 1) {
    fail('watchdog/invalid-backoff', 'attempt must be a positive integer');
  }
  const policy = normalizeWatchdogPolicy(policyOverrides);
  const raw = policy.baseBackoffMs * (policy.backoffFactor ** (attempt - 1));
  return Math.min(policy.maxBackoffMs, Math.floor(raw));
}

/**
 * Canonical JSON (object keys sorted recursively, undefined properties omitted).
 * Two semantically identical states always serialize to the same string.
 */
export function stableStringify(value) {
  const seen = new Set();
  const walk = (node) => {
    if (node === null) return 'null';
    const type = typeof node;
    if (type === 'number') return Number.isFinite(node) ? JSON.stringify(node === 0 ? 0 : node) : 'null';
    if (type === 'string' || type === 'boolean') return JSON.stringify(node);
    if (type === 'undefined' || type === 'function' || type === 'symbol') return undefined;
    if (type === 'bigint') fail('watchdog/unserializable', 'BigInt values are not serializable');
    if (seen.has(node)) fail('watchdog/unserializable', 'circular reference');
    seen.add(node);
    let out;
    if (Array.isArray(node)) {
      out = `[${node.map((item) => walk(item) ?? 'null').join(',')}]`;
    } else {
      const keys = Object.keys(node).filter((key) => node[key] !== undefined).sort();
      out = `{${keys.map((key) => `${JSON.stringify(key)}:${walk(node[key])}`).join(',')}}`;
    }
    seen.delete(node);
    return out;
  };
  const out = walk(value);
  return out === undefined ? 'null' : out;
}

/** Serialize the full coordinator state deterministically. */
export function serializeWatchdogState(state) {
  return stableStringify(state);
}

/** Serialize a decision deterministically (useful for equality / dedupe keys). */
export function serializeWatchdogDecision(decision) {
  return stableStringify(decision);
}

function stateIsValid(state) {
  return isPlainObject(state) && state.schema === STATE_SCHEMA;
}

/**
 * Rehydrate a previously serialized watchdog state. Validates the schema, the
 * embedded normalized policy and the top-level containers; throws otherwise.
 */
export function deserializeWatchdogState(serialized) {
  let parsed;
  if (typeof serialized === 'string') {
    try {
      parsed = JSON.parse(serialized);
    } catch {
      fail('watchdog/invalid-state', 'serialized state is not valid JSON');
    }
  } else {
    parsed = serialized;
  }
  if (!stateIsValid(parsed)) fail('watchdog/invalid-state', 'unexpected schema');
  let normalized;
  try {
    normalized = normalizeWatchdogPolicy(parsed.policy);
  } catch (error) {
    fail('watchdog/invalid-state', `embedded policy is invalid (${error.code ?? 'error'})`);
  }
  if (stableStringify(normalized) !== stableStringify(parsed.policy)) {
    fail('watchdog/invalid-state', 'embedded policy is not a normalized watchdog policy');
  }
  if (!isPlainObject(parsed.runs) || !isPlainObject(parsed.providers) || !isPlainObject(parsed.retryBudget)) {
    fail('watchdog/invalid-state', 'state must contain runs, providers and retryBudget');
  }
  const budget = parsed.retryBudget;
  if (
    budget.limit !== normalized.globalRetryBudget ||
    !Number.isInteger(budget.used) || !Number.isInteger(budget.remaining) ||
    budget.used + budget.remaining !== budget.limit || budget.used < 0
  ) {
    fail('watchdog/invalid-state', 'retryBudget is inconsistent with the policy');
  }
  return parsed;
}

/** Create the initial coordinator state (no runs observed yet). */
export function createWatchdogState(policyOverrides = {}) {
  const policy = normalizeWatchdogPolicy(policyOverrides);
  return {
    schema: STATE_SCHEMA,
    policy,
    retryBudget: { limit: policy.globalRetryBudget, used: 0, remaining: policy.globalRetryBudget },
    runs: {},
    providers: {},
  };
}

/* ------------------------------------------------------------------------- */
/* Observation validation                                                    */
/* ------------------------------------------------------------------------- */

function normalizeObservation(raw) {
  if (!isPlainObject(raw)) fail('watchdog/invalid-observation', 'observation must be an object');
  const {
    seq, at, runId, provider,
    heartbeatAt, progressTokens, diffDigest, toolCalls, newToolCalls, tokensUsed,
    failure, success, checkpoint, sideEffectState, alternateProvider, reassignAllowed,
  } = raw;

  if (!Number.isInteger(seq) || seq < 1) fail('watchdog/invalid-observation', 'seq must be a positive integer');
  assertNonNegativeNumber(at, 'at', 'watchdog/invalid-observation');
  assertNonEmptyString(runId, 'runId');

  const out = { seq, at, runId };

  if (provider !== undefined) {
    assertNonEmptyString(provider, 'provider');
    out.provider = provider;
  }
  if (heartbeatAt !== undefined) {
    assertNonNegativeNumber(heartbeatAt, 'heartbeatAt', 'watchdog/invalid-observation');
    if (heartbeatAt > at) fail('watchdog/invalid-observation', 'heartbeatAt cannot be after at');
    out.heartbeatAt = heartbeatAt;
  }
  if (progressTokens !== undefined) {
    assertInteger(progressTokens, { min: 0 }, 'progressTokens', 'watchdog/invalid-observation');
    out.progressTokens = progressTokens;
  }
  if (diffDigest !== undefined) {
    if (diffDigest !== null) assertNonEmptyString(diffDigest, 'diffDigest');
    out.diffDigest = diffDigest;
  }
  if (toolCalls !== undefined) {
    assertInteger(toolCalls, { min: 0 }, 'toolCalls', 'watchdog/invalid-observation');
    out.toolCalls = toolCalls;
  }
  if (newToolCalls !== undefined) {
    if (!Array.isArray(newToolCalls)) fail('watchdog/invalid-observation', 'newToolCalls must be an array');
    out.newToolCalls = newToolCalls.map((call, index) => {
      if (!isPlainObject(call)) fail('watchdog/invalid-observation', `newToolCalls[${index}] must be an object`);
      assertNonEmptyString(call.name, `newToolCalls[${index}].name`);
      const argsDigest = call.argsDigest === undefined ? '' : call.argsDigest;
      if (typeof argsDigest !== 'string') {
        fail('watchdog/invalid-observation', `newToolCalls[${index}].argsDigest must be a string`);
      }
      return { name: call.name, argsDigest };
    });
  }
  if (tokensUsed !== undefined) {
    assertInteger(tokensUsed, { min: 0 }, 'tokensUsed', 'watchdog/invalid-observation');
    out.tokensUsed = tokensUsed;
  }
  if (failure !== undefined) {
    if (failure === null) {
      out.failure = null;
    } else {
      if (!isPlainObject(failure)) fail('watchdog/invalid-observation', 'failure must be null or an object');
      assertNonEmptyString(failure.signature, 'failure.signature');
      if (failure.kind !== undefined && typeof failure.kind !== 'string') {
        fail('watchdog/invalid-observation', 'failure.kind must be a string when present');
      }
      if (failure.retryable !== undefined && typeof failure.retryable !== 'boolean') {
        fail('watchdog/invalid-observation', 'failure.retryable must be a boolean when present');
      }
      if (failure.handoffRecommended !== undefined && typeof failure.handoffRecommended !== 'boolean') {
        fail('watchdog/invalid-observation', 'failure.handoffRecommended must be a boolean when present');
      }
      out.failure = { signature: failure.signature, kind: failure.kind ?? null };
      if (typeof failure.retryable === 'boolean') out.failure.retryable = failure.retryable;
      if (typeof failure.handoffRecommended === 'boolean') {
        out.failure.handoffRecommended = failure.handoffRecommended;
      }
    }
  }
  if (success !== undefined) {
    if (typeof success !== 'boolean') fail('watchdog/invalid-observation', 'success must be a boolean');
    out.success = success;
  }
  if (checkpoint !== undefined) {
    if (checkpoint === null) {
      out.checkpoint = null;
    } else {
      if (!isPlainObject(checkpoint)) fail('watchdog/invalid-observation', 'checkpoint must be null or an object');
      assertNonEmptyString(checkpoint.id, 'checkpoint.id');
      if (checkpoint.at !== undefined) assertNonNegativeNumber(checkpoint.at, 'checkpoint.at', 'watchdog/invalid-observation');
      out.checkpoint = { id: checkpoint.id, at: checkpoint.at ?? at };
    }
  }
  if (sideEffectState !== undefined) {
    if (!SIDE_EFFECT_STATES.includes(sideEffectState)) {
      fail('watchdog/invalid-observation', `sideEffectState must be one of: ${SIDE_EFFECT_STATES.join(', ')}`);
    }
    out.sideEffectState = sideEffectState;
  }
  if (alternateProvider !== undefined) {
    if (alternateProvider !== null) assertNonEmptyString(alternateProvider, 'alternateProvider');
    out.alternateProvider = alternateProvider;
  }
  if (reassignAllowed !== undefined) {
    if (typeof reassignAllowed !== 'boolean') fail('watchdog/invalid-observation', 'reassignAllowed must be a boolean');
    out.reassignAllowed = reassignAllowed;
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Pure helpers                                                              */
/* ------------------------------------------------------------------------- */

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function initialRunState(runId, provider, at) {
  return {
    runId,
    provider,
    createdAt: at,
    lastSeq: 0,
    lastAt: at,
    lastHeartbeatAt: at,
    lastProgressAt: at,
    lastProgressTokens: 0,
    lastDiffDigest: null,
    sameDiffCount: 0,
    toolCallsTotal: 0,
    toolWindow: [],
    tokensUsed: 0,
    lastFailureSignature: null,
    consecutiveFailures: 0,
    lastFailureRetryable: null,
    lastFailureHandoffRecommended: null,
    checkpoint: null,
    sideEffectState: 'none',
    alternateProvider: null,
    reassignAllowed: true,
    retriesUsed: 0,
    reassignmentsUsed: 0,
    backoff: null,
    ownershipEpoch: 1,
    breaker: { failures: 0, openedAt: null },
    lastCondition: null,
    lastAction: null,
    lastCheckpointRecommended: false,
    lastDecision: null,
    lastObservationDigest: null,
  };
}

function circuitView(breaker, now, failureThreshold, cooldownMs) {
  const failures = breaker?.failures ?? 0;
  const openedAt = breaker?.openedAt ?? null;
  if (failures < failureThreshold) {
    return {
      state: 'closed', allowRequest: true, probe: false,
      failures, failureThreshold, openedAt: null, nextProbeAt: null, retryAfterMs: 0,
    };
  }
  if (openedAt === null) {
    return {
      state: 'open', allowRequest: false, probe: false,
      failures, failureThreshold, openedAt: null, nextProbeAt: null, retryAfterMs: null,
    };
  }
  const nextProbeAt = openedAt + cooldownMs;
  if (now >= nextProbeAt) {
    return {
      state: 'half_open', allowRequest: true, probe: true,
      failures, failureThreshold, openedAt, nextProbeAt, retryAfterMs: 0,
    };
  }
  return {
    state: 'open', allowRequest: false, probe: false,
    failures, failureThreshold, openedAt, nextProbeAt, retryAfterMs: nextProbeAt - now,
  };
}

function bumpBreaker(breaker, now, threshold, cooldownMs) {
  const before = circuitView(breaker, now, threshold, cooldownMs);
  breaker.failures += 1;
  if (breaker.failures >= threshold && (before.state === 'closed' || before.state === 'half_open')) {
    breaker.openedAt = now;
  }
  const after = circuitView(breaker, now, threshold, cooldownMs);
  return { before, after };
}

function resetBreaker(breaker, now, threshold, cooldownMs) {
  const before = circuitView(breaker, now, threshold, cooldownMs);
  breaker.failures = 0;
  breaker.openedAt = null;
  const after = circuitView(breaker, now, threshold, cooldownMs);
  return { before, after };
}

function consumeBudget(next) {
  const budget = next.retryBudget;
  if (budget.remaining <= 0) fail('watchdog/invariant', 'attempted to consume an exhausted retry budget');
  budget.used += 1;
  budget.remaining -= 1;
}

/** Deterministic evaluation of whether a reassignment would be allowed. */
function evaluateReassign({ run, policy, budget, at, alternateView }) {
  const blockedReasons = [];
  if (run.reassignmentsUsed >= policy.maxReassignments) blockedReasons.push('reassign_limit_reached');
  if (run.reassignAllowed === false) blockedReasons.push('reassignment_not_allowed');
  const runView = circuitView(run.breaker, at, policy.runFailureThreshold, policy.runCooldownMs);
  if (runView.state === 'open') blockedReasons.push('run_circuit_open');
  if (!SAFE_RECOVERY_SIDE_EFFECT_STATES.includes(run.sideEffectState)) {
    blockedReasons.push(`side_effect_${run.sideEffectState}`);
  }
  if (!run.checkpoint) blockedReasons.push('checkpoint_missing');
  if (budget.remaining <= 0) blockedReasons.push('global_retry_budget_exhausted');

  const toProvider = run.alternateProvider;
  if (!toProvider || toProvider === run.provider) {
    blockedReasons.push('alternate_provider_required');
  } else if (alternateView.state === 'open') {
    blockedReasons.push('alternate_provider_circuit_open');
  }

  const allowed = blockedReasons.length === 0;
  return {
    allowed,
    reason: allowed ? 'safe_reassignment' : blockedReasons[0],
    blockedReasons,
    fromProvider: run.provider,
    toProvider: toProvider && toProvider !== run.provider ? toProvider : null,
    checkpointId: run.checkpoint?.id ?? null,
    invalidatePreviousWorker: allowed,
    ownershipEpoch: run.ownershipEpoch + (allowed ? 1 : 0),
  };
}

function guidanceFor({ primary, sideEffectState, reassign, checkpoint, handoffRecommended }) {
  const guidance = [];
  const sideEffectUnsafe = !SAFE_RECOVERY_SIDE_EFFECT_STATES.includes(sideEffectState);
  if (sideEffectUnsafe) {
    guidance.push('do_not_retry_or_reassign_until_side_effects_are_reconciled');
    guidance.push('inspect_remote_state');
  }
  if (primary === 'token_cap_exceeded') {
    guidance.push('stop_further_provider_calls_for_this_run');
    guidance.push('preserve_checkpoint');
    guidance.push('escalate_to_owner');
    return guidance;
  }
  if (primary === 'non_retryable_failure') {
    guidance.push('do_not_retry_failure');
    if (handoffRecommended) guidance.push('handoff_recommended');
    guidance.push('preserve_checkpoint');
    if (!reassign || !reassign.allowed) guidance.push('escalate_to_owner');
    return guidance;
  }
  if (sideEffectUnsafe) {
    guidance.push('preserve_checkpoint');
    guidance.push('escalate_to_owner');
    return guidance;
  }
  if (reassign && !reassign.allowed) {
    if (reassign.blockedReasons.includes('checkpoint_missing') && !checkpoint) {
      guidance.push('capture_checkpoint_before_reassignment');
    }
    guidance.push('preserve_checkpoint');
    guidance.push('escalate_to_owner');
  }
  return guidance;
}

function staleDecision({ state, run, obs, providerView, runView }) {
  const policy = state.policy;
  return {
    schema: DECISION_SCHEMA,
    runId: run.runId,
    seq: obs.seq,
    at: obs.at,
    provider: run.provider,
    condition: run.lastCondition ?? 'healthy',
    severity: 'info',
    action: 'ignore',
    reason: 'stale_observation',
    checkpoint: {
      recommended: false,
      reason: null,
      available: Boolean(run.checkpoint),
      checkpointId: run.checkpoint?.id ?? null,
    },
    backoff: null,
    reassign: null,
    circuits: { provider: providerView, run: runView },
    diagnostics: {
      conditions: [],
      stale: true,
      lastSeq: run.lastSeq,
      retryBudget: { ...state.retryBudget },
      evidence: { elapsedMs: obs.at - run.createdAt, tokensUsed: run.tokensUsed },
      guidance: [],
      thresholds: { heartbeatTimeoutMs: policy.heartbeatTimeoutMs, noProgressTimeoutMs: policy.noProgressTimeoutMs },
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Reducer                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Apply one observation to the coordinator state.
 *
 * @param state state returned by createWatchdogState()/applyWatchdogObservation()/deserializeWatchdogState()
 * @param observation `{ seq, at, runId, provider?, heartbeatAt?, progressTokens?, diffDigest?,
 *   toolCalls?, newToolCalls?, tokensUsed?, failure?, success?, checkpoint?,
 *   sideEffectState?, alternateProvider?, reassignAllowed? }`
 * @returns `{ state, decision, events }` — `state` is a new object; the input state is never mutated.
 *
 * Idempotency: `(runId, seq)` identifies an observation. Replaying the exact
 * last observation returns the original decision, the same state and no new
 * events. Reusing a seq with different content throws watchdog/seq-conflict.
 * An observation with a lower seq is ignored (decision.action === 'ignore').
 */
export function applyWatchdogObservation(state, observation) {
  if (!stateIsValid(state)) {
    fail('watchdog/invalid-state', 'expected a state created by createWatchdogState() or deserializeWatchdogState()');
  }
  const policy = state.policy;
  const obs = normalizeObservation(observation);
  const { seq, at, runId } = obs;
  const existing = state.runs[runId];
  const isFirstObservation = existing === undefined;

  if (existing) {
    if (seq === existing.lastSeq) {
      if (stableStringify(obs) !== existing.lastObservationDigest) {
        fail('watchdog/seq-conflict', `observation seq ${seq} for run "${runId}" was already used with different content`);
      }
      return { state, decision: existing.lastDecision, events: [] };
    }
    if (seq < existing.lastSeq) {
      const providerBreaker = state.providers[existing.provider] ?? { failures: 0, openedAt: null };
      return {
        state,
        decision: staleDecision({
          state,
          run: existing,
          obs,
          providerView: circuitView(providerBreaker, at, policy.providerFailureThreshold, policy.providerCooldownMs),
          runView: circuitView(existing.breaker, at, policy.runFailureThreshold, policy.runCooldownMs),
        }),
        events: [],
      };
    }
    if (at < existing.lastAt) {
      fail('watchdog/clock-regression', `observation at ${at} is before the previous observation at ${existing.lastAt}`);
    }
  }

  const next = cloneJson(state);
  const events = [];
  const pushEvent = (type, data) => {
    events.push({
      schema: EVENT_SCHEMA,
      type,
      at,
      seq,
      runId,
      provider: next.runs[runId]?.provider ?? obs.provider ?? null,
      data: data ?? null,
    });
  };

  let run = next.runs[runId];
  if (!run) {
    if (!obs.provider) fail('watchdog/invalid-observation', 'provider is required on the first observation of a run');
    run = initialRunState(runId, obs.provider, at);
    next.runs[runId] = run;
  } else if (obs.provider !== undefined && obs.provider !== run.provider) {
    fail('watchdog/provider-mismatch', `observation provider "${obs.provider}" does not match the run's current provider "${run.provider}"`);
  }
  if (!next.providers[run.provider]) next.providers[run.provider] = { failures: 0, openedAt: null };

  const prevCondition = run.lastCondition;
  const prevAction = run.lastAction;
  const prevToolCalls = run.toolCallsTotal;
  const prevProgressTokens = run.lastProgressTokens;

  /* ---- heartbeat: the observation itself proves liveness unless told otherwise ---- */
  if (obs.heartbeatAt !== undefined) run.lastHeartbeatAt = Math.max(run.lastHeartbeatAt, obs.heartbeatAt);
  else run.lastHeartbeatAt = Math.max(run.lastHeartbeatAt, at);

  /* ---- tool calls: cumulative counter and/or incremental calls ---- */
  const newCalls = obs.newToolCalls ?? [];
  if (obs.toolCalls !== undefined) {
    if (obs.toolCalls < prevToolCalls) fail('watchdog/counter-regression', 'toolCalls cannot decrease');
    run.toolCallsTotal = obs.toolCalls;
  } else {
    run.toolCallsTotal = prevToolCalls + newCalls.length;
  }
  const toolActivityAdvanced = run.toolCallsTotal > prevToolCalls || newCalls.length > 0;
  for (const call of newCalls) run.toolWindow.push({ at, name: call.name, argsDigest: call.argsDigest });
  const windowFloor = at - policy.toolLoopWindowMs;
  run.toolWindow = run.toolWindow.filter((entry) => entry.at > windowFloor);

  /* ---- actual progress tokens ---- */
  let progressAdvanced = false;
  if (obs.progressTokens !== undefined) {
    if (obs.progressTokens < prevProgressTokens) {
      fail('watchdog/counter-regression', 'progressTokens cannot decrease (counters are cumulative for the run lifetime)');
    }
    // The first observation establishes the progress baseline: nothing "advanced"
    // yet, so an initial snapshot that also reports a failure keeps that failure.
    progressAdvanced = !isFirstObservation && obs.progressTokens > prevProgressTokens;
    run.lastProgressTokens = obs.progressTokens;
    if (progressAdvanced) run.lastProgressAt = at;
  }

  /* ---- diff digest: repeated identical diff only counts alongside tool activity ---- */
  if (obs.diffDigest !== undefined) {
    if (obs.diffDigest === null) {
      run.lastDiffDigest = null;
      run.sameDiffCount = 0;
    } else if (run.lastDiffDigest === null || obs.diffDigest !== run.lastDiffDigest) {
      run.lastDiffDigest = obs.diffDigest;
      run.sameDiffCount = 1;
    } else if (progressAdvanced) {
      // Real progress happened (e.g. a build produced output); not a stuck diff.
      run.sameDiffCount = 0;
    } else if (toolActivityAdvanced) {
      run.sameDiffCount += 1;
    }
  }

  /* ---- token usage ---- */
  if (obs.tokensUsed !== undefined) {
    if (obs.tokensUsed < run.tokensUsed) fail('watchdog/counter-regression', 'tokensUsed cannot decrease');
    run.tokensUsed = obs.tokensUsed;
  }

  /* ---- failures + circuit breakers ---- */
  const providerBreaker = next.providers[run.provider];
  if (obs.failure !== undefined) {
    if (obs.failure === null) {
      run.consecutiveFailures = 0;
      run.lastFailureSignature = null;
      run.lastFailureRetryable = null;
      run.lastFailureHandoffRecommended = null;
    } else {
      if (obs.failure.signature === run.lastFailureSignature) {
        run.consecutiveFailures += 1;
      } else {
        run.lastFailureSignature = obs.failure.signature;
        run.consecutiveFailures = 1;
        run.lastFailureRetryable = null;
        run.lastFailureHandoffRecommended = null;
      }
      // The latest explicit classification for this failure streak governs.
      // Omitted flags keep the previous value of the same streak so a later
      // observation without the classifier fields cannot re-enable a retry.
      if (typeof obs.failure.retryable === 'boolean') run.lastFailureRetryable = obs.failure.retryable;
      if (typeof obs.failure.handoffRecommended === 'boolean') {
        run.lastFailureHandoffRecommended = obs.failure.handoffRecommended;
      }

      const providerBump = bumpBreaker(providerBreaker, at, policy.providerFailureThreshold, policy.providerCooldownMs);
      if (providerBump.before.state !== 'open' && providerBump.after.state === 'open') {
        pushEvent('watchdog.circuit_opened', {
          circuit: 'provider', key: run.provider, failures: providerBump.after.failures, openedAt: providerBump.after.openedAt,
        });
      }
      const runBump = bumpBreaker(run.breaker, at, policy.runFailureThreshold, policy.runCooldownMs);
      if (runBump.before.state !== 'open' && runBump.after.state === 'open') {
        pushEvent('watchdog.circuit_opened', {
          circuit: 'run', key: runId, failures: runBump.after.failures, openedAt: runBump.after.openedAt,
        });
      }
    }
  }
  if (progressAdvanced) {
    // Actual progress breaks a consecutive-failure streak.
    run.consecutiveFailures = 0;
    run.lastFailureSignature = null;
    run.lastFailureRetryable = null;
    run.lastFailureHandoffRecommended = null;
  }

  /* ---- explicit success closes both circuits and clears activity streaks ---- */
  if (obs.success === true) {
    run.consecutiveFailures = 0;
    run.lastFailureSignature = null;
    run.lastFailureRetryable = null;
    run.lastFailureHandoffRecommended = null;
    run.sameDiffCount = 0;
    run.toolWindow = [];

    const providerReset = resetBreaker(providerBreaker, at, policy.providerFailureThreshold, policy.providerCooldownMs);
    if (providerReset.before.state !== 'closed') {
      pushEvent('watchdog.circuit_closed', {
        circuit: 'provider', key: run.provider, previousState: providerReset.before.state, failures: 0,
      });
    }
    const runReset = resetBreaker(run.breaker, at, policy.runFailureThreshold, policy.runCooldownMs);
    if (runReset.before.state !== 'closed') {
      pushEvent('watchdog.circuit_closed', {
        circuit: 'run', key: runId, previousState: runReset.before.state, failures: 0,
      });
    }
  }

  /* ---- checkpoint / side-effect / reassignment facts reported by the caller ---- */
  if (obs.checkpoint !== undefined) {
    run.checkpoint = obs.checkpoint === null ? null : { id: obs.checkpoint.id, at: obs.checkpoint.at ?? at };
  }
  if (obs.sideEffectState !== undefined) run.sideEffectState = obs.sideEffectState;
  if (obs.alternateProvider !== undefined) run.alternateProvider = obs.alternateProvider;
  if (obs.reassignAllowed !== undefined) run.reassignAllowed = obs.reassignAllowed;

  /* ---- classification ---- */
  const conditions = [];
  const toolWindow = run.toolWindow;
  const identicalCounts = new Map();
  let maxIdenticalRepeat = 0;
  for (const call of toolWindow) {
    const key = `${call.name}\u0000${call.argsDigest}`;
    const count = (identicalCounts.get(key) ?? 0) + 1;
    identicalCounts.set(key, count);
    if (count > maxIdenticalRepeat) maxIdenticalRepeat = count;
  }
  const loopByRate = toolWindow.length > policy.maxToolCallsPerWindow;
  const loopByIdentical = maxIdenticalRepeat >= policy.maxIdenticalToolCalls;
  const nonRetryableFailure = run.consecutiveFailures > 0 && run.lastFailureRetryable === false;

  if (run.tokensUsed >= policy.tokenCap) conditions.push('token_cap_exceeded');
  if (nonRetryableFailure) conditions.push('non_retryable_failure');
  if (at - run.lastHeartbeatAt >= policy.heartbeatTimeoutMs) conditions.push('heartbeat_lost');
  if (loopByRate || loopByIdentical) conditions.push('runaway_tool_loop');
  if (run.consecutiveFailures >= policy.repeatedFailureThreshold) conditions.push('repeated_failure');
  if (at - run.lastProgressAt >= policy.noProgressTimeoutMs) conditions.push('stalled');
  if (run.sameDiffCount >= policy.repeatedDiffThreshold) conditions.push('repeated_diff');

  const primary = conditions[0] ?? null;
  const longBuild = primary === null && (at - run.createdAt >= policy.noProgressTimeoutMs);
  const tokenWarning = run.tokensUsed >= policy.tokenCap * policy.tokenWarnRatio && primary !== 'token_cap_exceeded';
  const checkpointRecommended = primary !== null || tokenWarning;
  const checkpointReason = primary ?? (tokenWarning ? 'token_warning' : null);

  const providerBefore = circuitView(providerBreaker, at, policy.providerFailureThreshold, policy.providerCooldownMs);
  const runBefore = circuitView(run.breaker, at, policy.runFailureThreshold, policy.runCooldownMs);

  /* ---- recovery decision ---- */
  let action;
  let reason;
  let backoff = null;
  let reassign = null;
  const sideEffectSafe = SAFE_RECOVERY_SIDE_EFFECT_STATES.includes(run.sideEffectState);

  const alternateBreaker = run.alternateProvider && next.providers[run.alternateProvider]
    ? next.providers[run.alternateProvider]
    : { failures: 0, openedAt: null };
  const alternateView = circuitView(alternateBreaker, at, policy.providerFailureThreshold, policy.providerCooldownMs);

  const applyReassignment = (reassignReason) => {
    const evaluation = evaluateReassign({ run, policy, budget: next.retryBudget, at, alternateView });
    reassign = evaluation;
    if (!evaluation.allowed) return false;
    const fromProvider = run.provider;
    const toProvider = run.alternateProvider;
    run.provider = toProvider;
    run.reassignmentsUsed += 1;
    run.ownershipEpoch += 1;
    run.backoff = null;
    consumeBudget(next);
    if (!next.providers[toProvider]) next.providers[toProvider] = { failures: 0, openedAt: null };
    reassign = {
      ...evaluation,
      fromProvider,
      toProvider,
      invalidatePreviousWorker: true,
      ownershipEpoch: run.ownershipEpoch,
    };
    action = 'reassign';
    reason = reassignReason;
    return true;
  };

  if (primary === null) {
    // Healthy: a pending backoff is cleared because the run is making progress.
    run.backoff = null;
    action = 'continue';
    reason = tokenWarning ? 'token_warning_checkpoint' : (longBuild ? 'long_build_with_progress' : 'progressing');
  } else if (primary === 'token_cap_exceeded') {
    // Token caps are terminal for automatic recovery: retrying would keep spending.
    // A prior retry schedule must not survive this terminal precedence decision.
    run.backoff = null;
    action = 'escalate';
    reason = 'token_cap_exceeded';
  } else if (!sideEffectSafe) {
    // Never duplicate an external side effect that is in flight, uncertain or quarantined.
    // This precedence escalation also clears any prior retry schedule.
    run.backoff = null;
    action = 'escalate';
    reason = `side_effect_${run.sideEffectState}`;
    reassign = evaluateReassign({ run, policy, budget: next.retryBudget, at, alternateView });
  } else if (primary === 'non_retryable_failure') {
    // The provider classifier said this failure is not retryable. Never
    // schedule a retry; immediately hand off when that is recommended and a
    // safe reassignment passes every gate, otherwise escalate with a reason.
    run.backoff = null;
    if (run.lastFailureHandoffRecommended === true) {
      if (!applyReassignment('handoff_recommended')) {
        action = 'escalate';
        reason = 'handoff_recommended';
      }
    } else {
      action = 'escalate';
      reason = 'non_retryable_failure';
    }
  } else if (run.backoff && at < run.backoff.nextRetryAt) {
    action = 'wait';
    reason = 'backoff_pending';
    backoff = {
      attempt: run.backoff.attempt,
      delayMs: run.backoff.delayMs,
      nextRetryAt: run.backoff.nextRetryAt,
      remainingMs: run.backoff.nextRetryAt - at,
    };
  } else {
    const retryCountsAllow = run.retriesUsed < policy.maxRetriesPerRun && next.retryBudget.remaining > 0;
    const circuitsAllow = providerBefore.state !== 'open' && runBefore.state !== 'open';
    if (retryCountsAllow && circuitsAllow) {
      run.retriesUsed += 1;
      consumeBudget(next);
      const delayMs = boundedBackoffMs(run.retriesUsed, policy);
      const nextRetryAt = at + delayMs;
      run.backoff = { attempt: run.retriesUsed, delayMs, scheduledAt: at, nextRetryAt };
      action = 'retry';
      reason = providerBefore.state === 'half_open' || runBefore.state === 'half_open'
        ? 'retry_probe_after_half_open'
        : 'backoff_scheduled';
      backoff = { attempt: run.retriesUsed, delayMs, nextRetryAt, remainingMs: delayMs };
    } else if (!applyReassignment('safe_reassignment')) {
      // Retry is not allowed and reassignment is blocked: this is a terminal
      // escalation for the current failure streak. A schedule still present
      // here is already expired (the wait branch above kept future ones), so a
      // terminal decision must not leave that stale retry state behind.
      run.backoff = null;
      action = 'escalate';
      reason = reassign.blockedReasons[0] ?? 'retry_exhausted';
    }
  }

  /* ---- events (transitions only; deterministic order) ---- */
  if (primary !== null) {
    if (prevCondition !== primary) {
      pushEvent('watchdog.condition_detected', { condition: primary, conditions });
    }
  } else {
    if (prevCondition && prevCondition !== 'healthy' && prevCondition !== 'long_build') {
      pushEvent('watchdog.recovered', { previousCondition: prevCondition });
    }
    if (longBuild && prevCondition !== 'long_build') {
      pushEvent('watchdog.long_build_acknowledged', { elapsedMs: at - run.createdAt, sinceProgressMs: at - run.lastProgressAt });
    }
  }
  if (checkpointRecommended && !run.lastCheckpointRecommended) {
    pushEvent('watchdog.checkpoint_recommended', {
      reason: checkpointReason,
      available: Boolean(run.checkpoint),
      checkpointId: run.checkpoint?.id ?? null,
    });
  }
  run.lastCheckpointRecommended = checkpointRecommended;

  if (action === 'retry') {
    pushEvent('watchdog.retry_scheduled', {
      attempt: backoff.attempt,
      delayMs: backoff.delayMs,
      nextRetryAt: backoff.nextRetryAt,
      retryBudgetRemaining: next.retryBudget.remaining,
    });
  } else if (action === 'wait' && prevAction !== 'wait') {
    pushEvent('watchdog.retry_waiting', { attempt: backoff.attempt, remainingMs: backoff.remainingMs });
  } else if (action === 'reassign') {
    pushEvent('watchdog.reassign_requested', {
      fromProvider: reassign.fromProvider,
      toProvider: reassign.toProvider,
      checkpointId: reassign.checkpointId,
      ownershipEpoch: reassign.ownershipEpoch,
    });
  } else if (action === 'escalate' && (prevAction !== 'escalate' || prevCondition !== primary)) {
    pushEvent('watchdog.escalated', {
      condition: primary,
      reason,
      blockedReasons: reassign?.blockedReasons ?? [],
    });
  }

  /* ---- post-action views and decision ---- */
  const providerAfter = circuitView(next.providers[run.provider], at, policy.providerFailureThreshold, policy.providerCooldownMs);
  const runAfter = circuitView(run.breaker, at, policy.runFailureThreshold, policy.runCooldownMs);
  const conditionLabel = primary ?? (longBuild ? 'long_build' : 'healthy');

  let severity;
  if (action === 'escalate') severity = 'critical';
  else if (action === 'continue') severity = checkpointRecommended ? 'warning' : 'info';
  else severity = 'warning';

  const evidence = {
    elapsedMs: at - run.createdAt,
    sinceHeartbeatMs: at - run.lastHeartbeatAt,
    sinceProgressMs: at - run.lastProgressAt,
    progressTokens: run.lastProgressTokens,
    sameDiffCount: run.sameDiffCount,
    consecutiveFailures: run.consecutiveFailures,
    lastFailureSignature: run.lastFailureSignature,
    lastFailureRetryable: run.lastFailureRetryable ?? null,
    lastFailureHandoffRecommended: run.lastFailureHandoffRecommended ?? null,
    tokensUsed: run.tokensUsed,
    toolWindowCount: run.toolWindow.length,
    identicalToolRepeatCount: maxIdenticalRepeat,
    toolCallsTotal: run.toolCallsTotal,
    sideEffectState: run.sideEffectState,
    checkpointId: run.checkpoint?.id ?? null,
    alternateProvider: run.alternateProvider,
    reassignAllowed: run.reassignAllowed,
    retriesUsed: run.retriesUsed,
    reassignmentsUsed: run.reassignmentsUsed,
    ownershipEpoch: run.ownershipEpoch,
  };

  const decision = {
    schema: DECISION_SCHEMA,
    runId,
    seq,
    at,
    provider: run.provider,
    condition: conditionLabel,
    severity,
    action,
    reason,
    checkpoint: {
      recommended: checkpointRecommended,
      reason: checkpointReason,
      available: Boolean(run.checkpoint),
      checkpointId: run.checkpoint?.id ?? null,
    },
    backoff,
    reassign,
    circuits: { provider: providerAfter, run: runAfter },
    diagnostics: {
      conditions,
      evidence,
      retryBudget: { limit: next.retryBudget.limit, used: next.retryBudget.used, remaining: next.retryBudget.remaining },
      thresholds: {
        heartbeatTimeoutMs: policy.heartbeatTimeoutMs,
        noProgressTimeoutMs: policy.noProgressTimeoutMs,
        repeatedDiffThreshold: policy.repeatedDiffThreshold,
        repeatedFailureThreshold: policy.repeatedFailureThreshold,
        maxToolCallsPerWindow: policy.maxToolCallsPerWindow,
        maxIdenticalToolCalls: policy.maxIdenticalToolCalls,
        tokenCap: policy.tokenCap,
        maxRetriesPerRun: policy.maxRetriesPerRun,
        maxReassignments: policy.maxReassignments,
      },
      circuitsBeforeRecovery: { provider: providerBefore, run: runBefore },
      blockedReasons: reassign?.blockedReasons ?? [],
      guidance: guidanceFor({
        primary,
        sideEffectState: run.sideEffectState,
        reassign,
        checkpoint: run.checkpoint,
        handoffRecommended: run.lastFailureHandoffRecommended === true,
      }),
    },
  };

  run.lastSeq = seq;
  run.lastAt = at;
  run.lastCondition = conditionLabel;
  run.lastAction = action;
  run.lastObservationDigest = stableStringify(obs);
  run.lastDecision = decision;

  return { state: next, decision, events };
}

/* ------------------------------------------------------------------------- */
/* Stateful convenience wrapper (still fully injected / deterministic)       */
/* ------------------------------------------------------------------------- */

/**
 * Thin stateful facade over applyWatchdogObservation. It never reads a clock:
 * the caller supplies `observation.at`. Use `serialize()`/`restore()` for
 * crash-durable rehydration.
 */
export class RunWatchdog {
  #state;

  constructor(policyOverrides = {}) {
    this.#state = createWatchdogState(policyOverrides);
  }

  static restore(serialized) {
    const watchdog = new RunWatchdog();
    watchdog.#state = deserializeWatchdogState(serialized);
    return watchdog;
  }

  get state() {
    return this.#state;
  }

  observe(observation) {
    const result = applyWatchdogObservation(this.#state, observation);
    this.#state = result.state;
    return result;
  }

  serialize() {
    return serializeWatchdogState(this.#state);
  }
}

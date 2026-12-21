import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_STATES,
  PROVIDER_STATE_SET,
  CLASSIFICATIONS,
  LOCAL_ONLY_CLASSIFICATIONS,
  ALLOWED_COST_CLASSES,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_FAILURE_THRESHOLD,
  classifyProviderFailure,
  backoffDelay,
  circuitState,
  CircuitBreaker,
  evaluateFailover,
  recoveryProbe,
} from '../src/failover.js';

const STATE_EXPECTATIONS = {
  available: { retryable: false, handoffRecommended: false },
  busy: { retryable: true, handoffRecommended: true },
  degraded: { retryable: true, handoffRecommended: true },
  rate_limited: { retryable: true, handoffRecommended: true },
  quota_exhausted: { retryable: false, handoffRecommended: true },
  subscription_expired: { retryable: false, handoffRecommended: true },
  auth_required: { retryable: false, handoffRecommended: true },
  offline: { retryable: true, handoffRecommended: true },
  disabled: { retryable: false, handoffRecommended: true },
  unknown: { retryable: false, handoffRecommended: false },
};

function candidate(overrides = {}) {
  return {
    provider: 'local',
    model: 'local-model',
    costClass: 'A',
    eligible: true,
    health: 'available',
    currentLoad: 0.2,
    quality: 85,
    ...overrides,
  };
}

function internalPolicy(overrides = {}) {
  return { classification: 'internal', minQuality: 0, ...overrides };
}

function rateLimitedFailure(extra = {}) {
  return { ...classifyProviderFailure({ state: 'rate_limited', provider: 'primary' }), provider: 'primary', ...extra };
}

test('provider states are exactly the normalized ten-state set', () => {
  assert.deepEqual([...PROVIDER_STATES], [
    'available',
    'busy',
    'degraded',
    'rate_limited',
    'quota_exhausted',
    'subscription_expired',
    'auth_required',
    'offline',
    'disabled',
    'unknown',
  ]);
  assert.deepEqual([...PROVIDER_STATE_SET], [...PROVIDER_STATES]);
  assert.deepEqual(CLASSIFICATIONS, [
    'public', 'internal', 'confidential', 'highly_confidential', 'restricted',
  ]);
  assert.deepEqual(LOCAL_ONLY_CLASSIFICATIONS, [
    'confidential', 'highly_confidential', 'restricted',
  ]);
  assert.deepEqual(ALLOWED_COST_CLASSES, ['A', 'B']);
});

test('every normalized state has honest retry/handoff defaults and no invented reset', () => {
  for (const [state, expected] of Object.entries(STATE_EXPECTATIONS)) {
    const result = classifyProviderFailure({ state });
    assert.equal(result.state, state);
    assert.equal(result.retryable, expected.retryable, `${state} retryable`);
    assert.equal(result.handoffRecommended, expected.handoffRecommended, `${state} handoff`);
    assert.equal(typeof result.reason, 'string');
    assert.ok(result.reason.length > 0);
    assert.equal('retryAfterMs' in result, false, `${state} must not invent a reset`);
  }
  assert.equal(classifyProviderFailure({ state: 'RATE-LIMITED' }).state, 'rate_limited');
});

test('clear observed signals map to normalized provider states', () => {
  const cases = [
    [{ output: 'HTTP 429 Too Many Requests' }, 'rate_limited'],
    [{ output: 'The provider is rate limiting this client' }, 'rate_limited'],
    [{ output: 'You have exceeded your quota for this billing period' }, 'quota_exhausted'],
    [{ output: 'usage limit reached for this account' }, 'quota_exhausted'],
    [{ output: 'Your subscription has expired' }, 'subscription_expired'],
    [{ output: 'subscription_expired' }, 'subscription_expired'],
    [{ output: 'HTTP 401 Unauthorized' }, 'auth_required'],
    [{ output: 'Not logged in. Please log in to continue.' }, 'auth_required'],
    [{ output: 'network is unreachable' }, 'offline'],
    [{ output: 'spawn failed: ECONNREFUSED' }, 'offline'],
    [{ output: 'runtime crash while executing request' }, 'degraded'],
    [{ output: 'spawn codex ENOENT' }, 'degraded'],
    [{ exitCode: 124 }, 'degraded'],
    [{ exitCode: 137 }, 'degraded'],
    [{ output: 'JavaScript heap out of memory' }, 'degraded'],
    [{ output: 'local memory pressure detected' }, 'degraded'],
    [{ output: 'maximum context length exceeded' }, 'degraded'],
    [{ output: 'exceeded maximum context window' }, 'degraded'],
    [{ output: 'server overloaded; try later' }, 'busy'],
    [{ output: 'account disabled by provider' }, 'disabled'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(classifyProviderFailure(input).state, expected, JSON.stringify(input));
  }

  const context = classifyProviderFailure({ output: 'context_length_exceeded' });
  assert.equal(context.state, 'degraded');
  assert.equal(context.retryable, false);
  assert.equal(context.handoffRecommended, true);
  assert.match(context.reason, /context window/i);

  const memory = classifyProviderFailure({ output: 'JavaScript heap out of memory' });
  assert.equal(memory.retryable, true);
  assert.equal(memory.handoffRecommended, true);

  const memoryViaKill = classifyProviderFailure({ exitCode: 137, output: 'Killed: out of memory' });
  assert.equal(memoryViaKill.state, 'degraded');
  assert.match(memoryViaKill.reason, /memory/i);

  const signal = classifyProviderFailure({ signal: 'SIGKILL' });
  assert.equal(signal.state, 'degraded');
  assert.equal(signal.retryable, true);
});

test('explicit normalized state takes precedence over contradictory text', () => {
  const result = classifyProviderFailure({ state: 'quota_exhausted', output: 'HTTP 429 rate limit' });
  assert.equal(result.state, 'quota_exhausted');
  assert.equal(result.retryable, false);
  assert.equal(result.handoffRecommended, true);
});

test('ambiguous output and generic failures stay unknown with no guessed reset', () => {
  const inputs = [
    {},
    { output: 'Something went wrong' },
    { output: 'command failed with error', exitCode: 1 },
    { output: 'Please check the logs; it might be temporary' },
    { signal: 'SIGTERM' },
    { state: 'mystery_state', output: 'unclear diagnostic' },
    { output: 'Something failed; retry after 30 seconds' },
  ];
  for (const input of inputs) {
    const result = classifyProviderFailure(input);
    assert.equal(result.state, 'unknown', JSON.stringify(input));
    assert.equal(result.retryable, false, JSON.stringify(input));
    assert.equal(result.handoffRecommended, false, JSON.stringify(input));
    assert.equal('retryAfterMs' in result, false, JSON.stringify(input));
    assert.match(result.reason, /unknown|ambiguous/i);
  }
});

test('explicit Retry-After, relative retry text, and absolute reset times are parsed', () => {
  const header = classifyProviderFailure({ output: 'HTTP 429 Too Many Requests\nRetry-After: 30' });
  assert.equal(header.state, 'rate_limited');
  assert.equal(header.retryAfterMs, 30_000);

  const natural = classifyProviderFailure({ output: 'Rate limited. Please try again in 20s.' });
  assert.equal(natural.retryAfterMs, 20_000);

  const milliseconds = classifyProviderFailure({ output: 'HTTP 429; Retry-After: 1500ms' });
  assert.equal(milliseconds.retryAfterMs, 1500);

  const jsonReset = classifyProviderFailure({
    output: JSON.stringify({ error: { message: 'usage limit exceeded', resets_at: 1_800_000_000 } }),
    now: 1_799_999_700_000,
  });
  assert.equal(jsonReset.state, 'quota_exhausted');
  assert.equal(jsonReset.retryAfterMs, 300_000);

  const isoReset = classifyProviderFailure({
    output: 'Rate limited; resets at 2026-12-21T08:00:00Z',
    now: Date.parse('2026-12-21T07:59:45Z'),
  });
  assert.equal(isoReset.retryAfterMs, 15_000);

  const httpDate = classifyProviderFailure({
    output: 'HTTP 429 Too Many Requests\nRetry-After: Mon, 21 Dec 2026 08:00:00 GMT',
    now: Date.parse('2026-12-21T07:59:45Z'),
  });
  assert.equal(httpDate.retryAfterMs, 15_000);

  const noNow = classifyProviderFailure({ output: 'Rate limited; resets at 2026-12-21T08:00:00Z' });
  assert.equal(noNow.state, 'rate_limited');
  assert.equal('retryAfterMs' in noNow, false);

  const noReset = classifyProviderFailure({ output: 'HTTP 429 Too Many Requests' });
  assert.equal(noReset.state, 'rate_limited');
  assert.equal('retryAfterMs' in noReset, false);

  const malformed = classifyProviderFailure({ output: 'Rate limited; Retry-After: soon' });
  assert.equal(malformed.state, 'rate_limited');
  assert.equal('retryAfterMs' in malformed, false);
});

test('provider name does not alter mapping or suggest account rotation', () => {
  const first = classifyProviderFailure({ output: 'HTTP 429 rate limit', provider: 'provider-a' });
  const second = classifyProviderFailure({ output: 'HTTP 429 rate limit', provider: 'provider-b' });
  assert.deepEqual(first, second);
  assert.match(first.reason, /do not rotate accounts/i);

  const quota = classifyProviderFailure({ state: 'quota_exhausted', provider: 'provider-a' });
  assert.match(quota.reason, /no paid fallback or account rotation/i);
});

test('backoff is deterministic, exponential, bounded, and jitter is caller-injected', () => {
  assert.equal(backoffDelay(0), 1000);
  assert.equal(backoffDelay(0, { baseMs: 250, maxMs: 1000 }), 250);
  assert.equal(backoffDelay(1, { baseMs: 250, maxMs: 1000 }), 500);
  assert.equal(backoffDelay(2, { baseMs: 250, maxMs: 1000 }), 1000);
  assert.equal(backoffDelay(3, { baseMs: 250, maxMs: 1000 }), 1000);
  assert.equal(backoffDelay(5000, { baseMs: 250, maxMs: 1234 }), 1234);
  assert.equal(backoffDelay(10000, { baseMs: 99_999, maxMs: 1234 }), 1234);

  const jitter = () => 0.5;
  assert.equal(backoffDelay(2, { baseMs: 250, maxMs: 1000, jitter }), 500);
  assert.equal(backoffDelay(2, { baseMs: 250, maxMs: 1000, jitter }), 500);
  assert.equal(backoffDelay(2, { baseMs: 250, maxMs: 1000, jitter: 0.25 }), 250);
  assert.equal(backoffDelay(3, { baseMs: 250, maxMs: 1000, jitter: 0 }), 0);

  for (const attempt of [0, 1, 2, 10, 100, 1000]) {
    for (const jitterValue of [undefined, 0, 0.25, 1]) {
      const delay = backoffDelay(attempt, { baseMs: 300, maxMs: 1700, jitter: jitterValue });
      assert.ok(delay >= 0 && delay <= 1700, `delay ${delay} at attempt ${attempt}`);
    }
  }

  assert.throws(() => backoffDelay(-1), /non-negative integer/);
  assert.throws(() => backoffDelay(1.5), /non-negative integer/);
  assert.throws(() => backoffDelay(0, { baseMs: 0 }), /positive/);
  assert.throws(() => backoffDelay(0, { jitter: 2 }), /between 0 and 1/);
  assert.throws(() => backoffDelay(0, { jitter: () => Number.NaN }), /between 0 and 1/);
});

test('circuitState enforces threshold, cooldown, and half-open probe decision', () => {
  let state = circuitState({ failures: 2, openedAt: null, now: 1500, cooldownMs: 1000 });
  assert.equal(state.state, 'closed');
  assert.equal(state.probe, false);
  assert.equal(state.allowRequest, true);
  assert.equal(state.openedAt, null);

  state = circuitState({ failures: 3, openedAt: 1000, now: 1500, cooldownMs: 1000, failureThreshold: 3 });
  assert.equal(state.state, 'open');
  assert.equal(state.probe, false);
  assert.equal(state.allowRequest, false);
  assert.equal(state.retryAfterMs, 500);
  assert.equal(state.nextProbeAt, 2000);

  state = circuitState({ failures: 3, openedAt: 1000, now: 2000, cooldownMs: 1000, failureThreshold: 3 });
  assert.equal(state.state, 'half_open');
  assert.equal(state.probe, true);
  assert.equal(state.allowRequest, true);
  assert.equal(state.retryAfterMs, 0);

  state = circuitState({ failures: 3, openedAt: 1000, now: 2500, cooldownMs: 1000, failureThreshold: 3 });
  assert.equal(state.state, 'half_open');
  assert.equal(state.probe, true);

  state = circuitState({ failures: 3, openedAt: null, now: 2500, cooldownMs: 1000, failureThreshold: 3 });
  assert.equal(state.state, 'open');
  assert.equal(state.probe, false);
  assert.equal(state.allowRequest, false);
  assert.equal(state.retryAfterMs, null);
  assert.equal(state.nextProbeAt, null);

  assert.equal(circuitState({ failures: 0, cooldownMs: 1000 }).state, 'closed');
  assert.throws(
    () => circuitState({ failures: 3, openedAt: 1000, now: 1500, cooldownMs: 10, failureThreshold: 0 }),
    /positive integer/,
  );
});

test('CircuitBreaker records failures, opens, allows a probe after cooldown, and resets on success', () => {
  const breaker = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
  assert.equal(breaker.snapshot(100).state, 'closed');
  assert.equal(breaker.failures, 0);

  let state = breaker.recordFailure(100);
  assert.equal(state.state, 'closed');
  assert.equal(state.failures, 1);
  assert.equal(breaker.openedAt, null);

  state = breaker.recordFailure(200);
  assert.equal(state.state, 'open');
  assert.equal(state.failures, 2);
  assert.equal(breaker.openedAt, 200);
  assert.equal(state.nextProbeAt, 1200);
  assert.equal(state.retryAfterMs, 1000);

  state = breaker.snapshot(1199);
  assert.equal(state.state, 'open');
  assert.equal(state.probe, false);
  assert.equal(state.retryAfterMs, 1);

  state = breaker.snapshot(1200);
  assert.equal(state.state, 'half_open');
  assert.equal(state.probe, true);

  state = breaker.recordFailure(1300);
  assert.equal(state.state, 'open');
  assert.equal(breaker.openedAt, 1300);
  assert.equal(state.nextProbeAt, 2300);

  state = breaker.snapshot(2300);
  assert.equal(state.state, 'half_open');
  assert.equal(state.probe, true);

  state = breaker.recordSuccess();
  assert.equal(state.state, 'closed');
  assert.equal(state.allowRequest, true);
  assert.equal(breaker.failures, 0);
  assert.equal(breaker.openedAt, null);
});

test('evaluateFailover selects the strongest eligible alternative on a retryable failure', () => {
  const local = candidate({ provider: 'local', model: 'local-a', costClass: 'A', quality: 86, currentLoad: 0.1 });
  const subscription = candidate({ provider: 'codex', model: 'codex-a', costClass: 'B', quality: 92, currentLoad: 0.4 });
  const weak = candidate({ provider: 'claude', model: 'claude-a', costClass: 'B', quality: 70, currentLoad: 0 });
  const result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [local, subscription, weak],
    policy: internalPolicy({ minQuality: 60 }),
  });

  assert.equal(result.decision, 'failover');
  assert.equal(result.candidate.provider, 'codex');
  assert.equal(result.candidate.model, 'codex-a');
  assert.equal(result.candidate.costClass, 'B');
  assert.equal(result.score, 88.8);
  assert.deepEqual(result.scoreParts, { quality: 92, loadHeadroom: 60, loadWeight: 0.1 });
  assert.deepEqual(result.candidate.flags, []);
  assert.equal(result.preserveWork, true);
  assert.equal(result.failureState, 'rate_limited');
  assert.equal(result.rejected.length, 0);
  assert.equal(result.ranked.length, 3);
  assert.equal(result.ranked[0], result.candidate);
  assert.ok(result.rationale.some((line) => line.includes('score 88.8')));
  assert.match(result.reason, /codex\/codex-a/);
});

test('terminal exhaustion and authentication failures trigger failover', () => {
  const failureStates = [
    'quota_exhausted',
    'subscription_expired',
    'auth_required',
    'disabled',
    'offline',
    'degraded',
    'busy',
  ];
  for (const state of failureStates) {
    const failure = { ...classifyProviderFailure({ state }), provider: 'primary' };
    const result = evaluateFailover({
      failure,
      candidates: [candidate({ provider: 'secondary', model: `model-${state}`, costClass: 'B', quality: 90 })],
      policy: internalPolicy(),
    });
    assert.equal(result.decision, 'failover', state);
    assert.equal(result.candidate.provider, 'secondary', state);
  }
});

test('classification privacy gate requires local capacity for protected classes and honors localOnly', () => {
  for (const classification of LOCAL_ONLY_CLASSIFICATIONS) {
    const external = candidate({ provider: 'external', model: 'ext', costClass: 'B', quality: 99 });
    const local = candidate({ provider: 'local', model: 'private', costClass: 'A', quality: 80 });

    const chosen = evaluateFailover({
      failure: rateLimitedFailure(),
      candidates: [external, local],
      policy: { classification, minQuality: 0 },
    });
    assert.equal(chosen.decision, 'failover', classification);
    assert.equal(chosen.candidate.provider, 'local', classification);
    assert.ok(chosen.rejected[0].reasons.some((reason) => /privacy gate/.test(reason)));

    const waiting = evaluateFailover({
      failure: rateLimitedFailure(),
      candidates: [external],
      policy: { classification, minQuality: 0 },
    });
    assert.equal(waiting.decision, 'waiting', classification);
    assert.equal(waiting.preserveWork, true);
    assert.ok(waiting.rejected[0].reasons.some((reason) => /privacy gate/.test(reason)));
  }

  const localOnly = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [candidate({ provider: 'external', model: 'ext', costClass: 'B', quality: 99 })],
    policy: internalPolicy({ localOnly: true }),
  });
  assert.equal(localOnly.decision, 'waiting');
  assert.ok(localOnly.rejected[0].reasons.some((reason) => /require local-only/.test(reason)));

  for (const classification of [undefined, null, 'top_secret', 123]) {
    const result = evaluateFailover({
      failure: rateLimitedFailure(),
      candidates: [candidate()],
      policy: { classification, minQuality: 0 },
    });
    assert.equal(result.decision, 'waiting');
    assert.ok(result.rejected[0].reasons.some((reason) => /privacy gate fails closed/.test(reason)));
  }
});

test('cost policy allows only A/B and C-F cannot be enabled through policy', () => {
  for (const costClass of ['C', 'D', 'E', 'F']) {
    const result = evaluateFailover({
      failure: rateLimitedFailure(),
      candidates: [candidate({ provider: `paid-${costClass}`, costClass, quality: 100 })],
      policy: internalPolicy({ allowedCostClasses: ['A', 'B', 'C', 'D', 'E', 'F'] }),
    });
    assert.equal(result.decision, 'waiting', costClass);
    assert.equal(result.candidate, null);
    assert.equal(result.preserveWork, true);
    assert.match(result.reason, /no eligible alternative/);
    assert.ok(result.rejected[0].reasons.some((reason) => reason.includes(`cost class ${costClass} is blocked`)));
  }

  const narrowed = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [
      candidate({ provider: 'local', model: 'a-model', costClass: 'A', quality: 80 }),
      candidate({ provider: 'subscription', model: 'b-model', costClass: 'B', quality: 99 }),
    ],
    policy: internalPolicy({ allowedCostClasses: ['A'] }),
  });
  assert.equal(narrowed.decision, 'failover');
  assert.equal(narrowed.candidate.costClass, 'A');
  assert.ok(narrowed.rejected[0].reasons.some((reason) => /narrowed policy/.test(reason)));

  const unknown = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [candidate({ costClass: 'free-ish', quality: 100 })],
    policy: internalPolicy(),
  });
  assert.equal(unknown.decision, 'waiting');
  assert.ok(unknown.rejected[0].reasons.some((reason) => /only A\/B permitted/.test(reason)));
});

test('eligibility, health, quality threshold, and same-provider gates reject alternatives', () => {
  const valid = candidate({ provider: 'valid', model: 'valid-model', quality: 75 });
  const ineligible = candidate({ provider: 'ineligible', quality: 100, eligible: false });
  let result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [ineligible, valid],
    policy: internalPolicy({ minQuality: 70 }),
  });
  assert.equal(result.decision, 'failover');
  assert.equal(result.candidate.provider, 'valid');
  assert.ok(result.rejected[0].reasons.some((reason) => /eligibility is not verified/.test(reason)));

  const offline = candidate({ provider: 'offline-provider', quality: 100, health: 'offline' });
  const busy = candidate({ provider: 'busy-provider', quality: 100, health: 'busy' });
  result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [offline, busy, valid],
    policy: internalPolicy({ minQuality: 70 }),
  });
  assert.equal(result.candidate.provider, 'valid');
  assert.ok(result.rejected.some((entry) => entry.provider === 'offline-provider' && entry.reasons.some((reason) => /health/.test(reason))));
  assert.ok(result.rejected.some((entry) => entry.provider === 'busy-provider' && entry.reasons.some((reason) => /health/.test(reason))));

  const below = candidate({ provider: 'below', quality: 69.9 });
  const scored = candidate({ provider: 'scored', quality: 70 });
  result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [below, scored],
    policy: internalPolicy({ minQuality: 70 }),
  });
  assert.equal(result.candidate.provider, 'scored');
  assert.ok(result.rejected[0].reasons.some((reason) => /below threshold 70/.test(reason)));

  const unscored = candidate({ provider: 'unscored', quality: undefined, benchmarkScore: undefined });
  result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [unscored, scored],
    policy: internalPolicy({ minQuality: 70 }),
  });
  assert.equal(result.candidate.provider, 'scored');
  assert.ok(result.rejected[0].reasons.some((reason) => /quality is unknown; excluded rather than estimated/.test(reason)));

  const alias = candidate({ provider: 'alias', quality: undefined, benchmarkScore: 91 });
  result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [alias],
    policy: internalPolicy({ minQuality: 90 }),
  });
  assert.equal(result.decision, 'failover');
  assert.equal(result.candidate.quality, 91);

  const sameProvider = candidate({ provider: 'primary', model: 'same-provider-model', quality: 100 });
  const secondary = candidate({ provider: 'secondary', model: 'secondary-model', quality: 70 });
  result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [sameProvider, secondary],
    policy: internalPolicy({ minQuality: 0 }),
  });
  assert.equal(result.decision, 'failover');
  assert.equal(result.candidate.provider, 'secondary');
  assert.ok(result.rejected[0].reasons.some((reason) => /same provider .* account rotation/.test(reason)));

  result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [sameProvider],
    policy: internalPolicy({ minQuality: 0 }),
  });
  assert.equal(result.decision, 'waiting');
});

test('unknown failures stay on the original path below threshold and switch only at threshold or with an open circuit', () => {
  const ambiguous = { consecutiveFailures: 2, output: 'Something went wrong', exitCode: 1 };
  const first = evaluateFailover({
    failure: ambiguous,
    candidates: [candidate({ provider: 'alternative', quality: 99 })],
    policy: internalPolicy({ unknownFailureThreshold: 3 }),
  });
  assert.equal(first.decision, 'retry');
  assert.equal(first.candidate, null);
  assert.equal(first.failureState, 'unknown');
  assert.equal(first.unknownFailureCount, 2);
  assert.equal(first.unknownFailureThreshold, 3);
  assert.equal(first.preserveWork, true);
  assert.match(first.reason, /below threshold 3/);
  assert.match(first.reason, /do not immediately switch/);

  const noCandidates = evaluateFailover({
    failure: ambiguous,
    candidates: [],
    policy: internalPolicy({ unknownFailureThreshold: 3 }),
  });
  assert.equal(noCandidates.decision, 'retry');
  assert.equal(noCandidates.preserveWork, true);

  const atThreshold = evaluateFailover({
    failure: { ...ambiguous, consecutiveFailures: 3 },
    candidates: [candidate({ provider: 'alternative', quality: 99 })],
    policy: internalPolicy({ unknownFailureThreshold: 3 }),
  });
  assert.equal(atThreshold.decision, 'failover');
  assert.equal(atThreshold.candidate.provider, 'alternative');
  assert.equal(atThreshold.unknownFailureCount, 3);

  const defaultThreshold = evaluateFailover({
    failure: { consecutiveFailures: DEFAULT_FAILURE_THRESHOLD, output: 'ambiguous' },
    candidates: [candidate({ provider: 'alternative', quality: 99 })],
    policy: internalPolicy(),
  });
  assert.equal(defaultThreshold.decision, 'failover');
  assert.equal(defaultThreshold.unknownFailureThreshold, DEFAULT_FAILURE_THRESHOLD);

  const circuitOpen = evaluateFailover({
    failure: { output: 'ambiguous', circuitOpen: true },
    candidates: [candidate({ provider: 'alternative', quality: 99 })],
    policy: internalPolicy({ unknownFailureThreshold: 10 }),
  });
  assert.equal(circuitOpen.decision, 'failover');
  assert.equal(circuitOpen.unknownFailureCount, 0);

  const partiallyClassified = evaluateFailover({
    failure: { state: 'unknown', output: 'HTTP 429 Too Many Requests' },
    candidates: [candidate({ provider: 'alternative', quality: 99 })],
    policy: internalPolicy(),
  });
  assert.equal(partiallyClassified.decision, 'failover');
  assert.equal(partiallyClassified.failureState, 'rate_limited');
});

test('no eligible alternative returns waiting with preserved-work flag and a reason', () => {
  const noCandidates = evaluateFailover({
    failure: { ...classifyProviderFailure({ state: 'quota_exhausted' }), provider: 'primary' },
    candidates: [],
    policy: internalPolicy(),
  });
  assert.equal(noCandidates.decision, 'waiting');
  assert.equal(noCandidates.candidate, null);
  assert.equal(noCandidates.preserveWork, true);
  assert.match(noCandidates.reason, /no alternative candidates/);
  assert.deepEqual(noCandidates.rejected, []);

  const allRejected = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [
      candidate({ provider: 'paid', costClass: 'D', quality: 100 }),
      candidate({ provider: 'offline', health: 'offline', quality: 100 }),
    ],
    policy: internalPolicy(),
  });
  assert.equal(allRejected.decision, 'waiting');
  assert.equal(allRejected.candidate, null);
  assert.equal(allRejected.preserveWork, true);
  assert.match(allRejected.reason, /no eligible alternative/);
  assert.match(allRejected.reason, /work is preserved/);
  assert.equal(allRejected.rejected.length, 2);
  assert.equal(allRejected.ranked.length, 0);
});

test('currentLoad affects the simple score and unknown load is flagged rather than estimated', () => {
  const unknownLoad = candidate({ provider: 'unknown-load', quality: 90, currentLoad: undefined });
  let result = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [unknownLoad],
    policy: internalPolicy(),
  });
  assert.equal(result.decision, 'failover');
  assert.equal(result.score, 90);
  assert.deepEqual(result.scoreParts, { quality: 90, loadHeadroom: null, loadWeight: null });
  assert.deepEqual(result.candidate.flags, ['currentLoadUnknown']);
  assert.match(result.rationale[2], /currentLoad unknown/);

  const loaded = candidate({ provider: 'loaded', quality: 90, currentLoad: 0.8 });
  const idle = candidate({ provider: 'idle', quality: 80, currentLoad: 0.1 });
  const balanced = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [loaded, idle],
    policy: internalPolicy({ loadWeight: 0.5 }),
  });
  assert.equal(balanced.decision, 'failover');
  assert.equal(balanced.candidate.provider, 'idle');
  assert.equal(balanced.score, 85);
  assert.deepEqual(balanced.scoreParts, { quality: 80, loadHeadroom: 90, loadWeight: 0.5 });
  assert.ok(balanced.rejected.length === 0);

  const qualityOnly = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [loaded, idle],
    policy: internalPolicy({ loadWeight: 0 }),
  });
  assert.equal(qualityOnly.candidate.provider, 'loaded');
  assert.equal(qualityOnly.score, 90);
});

test('evaluation is deterministic, tie-breaks deterministically, and does not mutate candidates', () => {
  const firstCandidate = Object.freeze(candidate({ provider: 'z-provider', model: 'same', quality: 90, currentLoad: 0.2 }));
  const secondCandidate = Object.freeze(candidate({ provider: 'a-provider', model: 'same', quality: 90, currentLoad: 0.2 }));
  const orderA = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [firstCandidate, secondCandidate],
    policy: internalPolicy(),
  });
  const orderB = evaluateFailover({
    failure: rateLimitedFailure(),
    candidates: [secondCandidate, firstCandidate],
    policy: internalPolicy(),
  });
  assert.equal(orderA.decision, 'failover');
  assert.equal(orderA.candidate.provider, 'a-provider');
  assert.deepEqual(orderA, orderB);
  assert.equal('score' in firstCandidate, false);
  assert.equal('scoreParts' in firstCandidate, false);
  assert.equal('flags' in firstCandidate, false);
  assert.deepEqual(orderA.ranked.map((entry) => entry.provider), ['a-provider', 'z-provider']);
});

test('recoveryProbe returns one deterministic original-provider recheck after cooldown', () => {
  const failure = rateLimitedFailure();
  const scheduled = recoveryProbe({ failure, policy: { cooldownMs: 60_000 }, now: 10_000 });
  assert.equal(scheduled.action, 'probe');
  assert.equal(scheduled.probe, true);
  assert.equal(scheduled.provider, 'primary');
  assert.equal(scheduled.state, 'rate_limited');
  assert.equal(scheduled.delayMs, 60_000);
  assert.equal(scheduled.dueAt, 70_000);
  assert.equal(scheduled.cooldownMs, 60_000);
  assert.equal('retryAfterMs' in scheduled, false);
  assert.match(scheduled.reason, /original provider after the documented cooldown/);
  assert.equal(DEFAULT_COOLDOWN_MS, 300_000);

  const explicitLonger = {
    ...classifyProviderFailure({ output: 'HTTP 429 Too Many Requests\nRetry-After: 120', provider: 'primary' }),
    provider: 'primary',
  };
  assert.equal(explicitLonger.retryAfterMs, 120_000);
  const boundedByExplicit = recoveryProbe({ failure: explicitLonger, policy: { cooldownMs: 5000 }, now: 1000 });
  assert.equal(boundedByExplicit.delayMs, 120_000);
  assert.equal(boundedByExplicit.dueAt, 121_000);
  assert.equal(boundedByExplicit.retryAfterMs, 120_000);
  assert.match(boundedByExplicit.reason, /explicit provider Retry-After\/reset delay exceeds/);

  const explicitShorter = recoveryProbe({
    failure: { ...failure, retryAfterMs: 2000 },
    policy: { cooldownMs: 5000 },
    now: 1000,
  });
  assert.equal(explicitShorter.delayMs, 5000);
  assert.equal(explicitShorter.dueAt, 6000);
  assert.equal(explicitShorter.retryAfterMs, 2000);

  const parsedAtScheduleTime = recoveryProbe({
    failure: { state: 'rate_limited', provider: 'rate-provider', output: 'Retry-After: 42' },
    policy: { cooldownMs: 1000 },
    now: 5000,
  });
  assert.equal(parsedAtScheduleTime.provider, 'rate-provider');
  assert.equal(parsedAtScheduleTime.delayMs, 42_000);
  assert.equal(parsedAtScheduleTime.dueAt, 47_000);
  assert.equal(parsedAtScheduleTime.retryAfterMs, 42_000);

  const providerFromPolicy = recoveryProbe({
    failure: { state: 'offline' },
    policy: { cooldownMs: 1000, provider: 'original' },
    now: 5000,
  });
  assert.equal(providerFromPolicy.provider, 'original');
  assert.equal(providerFromPolicy.action, 'probe');

  const available = recoveryProbe({
    failure: classifyProviderFailure({ state: 'available', provider: 'primary' }),
    policy: { cooldownMs: 1000 },
    now: 5000,
  });
  assert.equal(available.action, 'none');
  assert.equal(available.probe, false);
  assert.equal(available.dueAt, null);
  assert.equal(available.delayMs, null);
  assert.equal(available.state, 'available');

  assert.throws(() => recoveryProbe({ failure, policy: { cooldownMs: 1000 } }), /now must be a finite number/);
});

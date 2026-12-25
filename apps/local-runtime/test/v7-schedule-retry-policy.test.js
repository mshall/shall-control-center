// V7 S-03 — pure schedule retry policy: defaults, validation, classification,
// deterministic exponential backoff + jitter, Retry-After parsing/bounding and
// circuit-breaker state transitions. No database, clock, timer or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEDULE_RETRY_DEFAULTS, SCHEDULE_RETRY_CLASSIFICATIONS,
  normalizeScheduleRetryPolicy, classifyScheduleFailure, computeRetryDelayMs,
  parseRetryAfterRaw, clampRetryAfterMs, extractRetryAfterMs,
  circuitBreakerState, retryDeadLetterReasonForClassification, SCHEDULE_RETRY_EVENTS,
} from '../../../packages/shall-product/src/scheduleRetry.js';

test('S-03 policy: conservative exponential defaults and strict validation', () => {
  // Defaults are bounded, exponential and never immediate.
  assert.equal(SCHEDULE_RETRY_DEFAULTS.baseDelayMs, 30_000);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.multiplier, 2);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.maxDelayMs, 15 * 60_000);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.jitterRatio, 0.2);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.maxRetriesPerWindow, 10);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.windowMs, 60 * 60_000);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.circuitBreakerThreshold, 5);
  assert.equal(SCHEDULE_RETRY_DEFAULTS.circuitBreakerCooldownMs, 5 * 60_000);
  assert.ok(SCHEDULE_RETRY_DEFAULTS.baseDelayMs > 0, 'base delay is not zero: no immediate retry');

  const normalized = normalizeScheduleRetryPolicy({ baseDelayMs: 1000, jitterRatio: 0 });
  assert.equal(normalized.baseDelayMs, 1000);
  assert.equal(normalized.jitterRatio, 0);
  assert.equal(normalized.multiplier, SCHEDULE_RETRY_DEFAULTS.multiplier);
  assert.ok(Object.isFrozen(normalized));

  // Unknown fields are rejected (a typo can never silently disable a guard).
  assert.throws(() => normalizeScheduleRetryPolicy({ unknownKnob: 1 }), /not a supported field/);
  assert.throws(() => normalizeScheduleRetryPolicy('nope'), /must be an object/);
  // Zero base delay / negative jitter / inverted max delay are rejected.
  assert.throws(() => normalizeScheduleRetryPolicy({ baseDelayMs: 0 }), /between 1/);
  assert.throws(() => normalizeScheduleRetryPolicy({ jitterRatio: 1.5 }), /between 0 and 1/);
  assert.throws(() => normalizeScheduleRetryPolicy({ baseDelayMs: 5000, maxDelayMs: 1000 }), /maxDelayMs must be >=/);
  assert.throws(() => normalizeScheduleRetryPolicy({ maxRetriesPerWindow: -1 }), /between 0/);
  assert.throws(() => normalizeScheduleRetryPolicy({ circuitBreakerThreshold: 0 }), /between 1/);
});

test('S-03 backoff: exponential growth without jitter, capped at maxDelayMs', () => {
  const policy = normalizeScheduleRetryPolicy({ baseDelayMs: 1000, multiplier: 2, maxDelayMs: 5000, jitterRatio: 0 });
  const delays = [1, 2, 3, 4, 5, 9].map((failedAttempt) =>
    computeRetryDelayMs({ failedAttempt, policy, rng: () => 0.5 }).delayMs);
  assert.deepEqual(delays, [1000, 2000, 4000, 5000, 5000, 5000], 'exponential growth then max delay cap');
  for (const delay of delays) assert.ok(delay >= 1 && delay <= policy.maxDelayMs);
});

test('S-03 jitter: deterministic for an injected RNG and bounded in [raw*(1-r), raw]', () => {
  const policy = normalizeScheduleRetryPolicy({ baseDelayMs: 1000, multiplier: 2, maxDelayMs: 10_000, jitterRatio: 0.2 });
  const at = (rng) => computeRetryDelayMs({ failedAttempt: 1, policy, rng }).delayMs;
  assert.equal(at(() => 0), 800, 'rng=0 -> lower jitter bound');
  assert.equal(at(() => 0.5), 900, 'rng=0.5 -> deterministic midpoint');
  assert.equal(at(() => 1), 1000, 'rng=1 -> raw exponential upper bound');
  // Same RNG sequence => identical value.
  const a = computeRetryDelayMs({ failedAttempt: 3, policy, rng: () => 0.42 });
  const b = computeRetryDelayMs({ failedAttempt: 3, policy, rng: () => 0.42 });
  assert.equal(a.delayMs, b.delayMs);
  assert.equal(a.delayMs, Math.round(Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.multiplier ** 2) * (0.8 + 0.2 * 0.42)));
  // Deterministic pseudo-random sweep stays inside bounds for every attempt.
  let seed = 123456789;
  const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let failedAttempt = 1; failedAttempt <= 6; failedAttempt += 1) {
    const raw = Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.multiplier ** (failedAttempt - 1));
    for (let i = 0; i < 50; i += 1) {
      const delay = computeRetryDelayMs({ failedAttempt, policy, rng }).delayMs;
      assert.ok(delay >= Math.round(raw * (1 - policy.jitterRatio)) - 1 && delay <= raw,
        `attempt ${failedAttempt}: ${delay} within [${Math.round(raw * 0.8)}, ${raw}]`);
      assert.ok(Number.isInteger(delay) && delay >= 1 && delay <= policy.maxDelayMs);
    }
  }
  // RNG failures never produce a zero/infinite delay.
  assert.equal(at(() => NaN), 800);
  assert.equal(at(() => { throw new Error('rng broken'); }), 800);
});

test('S-03 Retry-After: seconds, duration, HTTP-date parse and clamp to maxDelayMs', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(parseRetryAfterRaw('120'), 120_000, 'numeric header is seconds');
  assert.equal(parseRetryAfterRaw('1.5s'), 1500);
  assert.equal(parseRetryAfterRaw('2m'), 120_000);
  assert.equal(parseRetryAfterRaw('1500ms'), 1500);
  assert.equal(parseRetryAfterRaw('Thu, 01 Jan 2026 00:02:00 GMT', now), 120_000, 'HTTP-date is relative to now');
  assert.equal(parseRetryAfterRaw('Thu, 01 Jan 2026 00:02:00 GMT', now + 300_000), 0, 'past HTTP-date -> 0');
  assert.equal(parseRetryAfterRaw('not-a-value', now), null);
  assert.equal(clampRetryAfterMs(999_999, 60_000), 60_000, 'bounded by maxDelayMs');
  assert.equal(clampRetryAfterMs(-5, 60_000), 0);

  // Extraction from structured error text, then honouring + bounding in delay.
  const err = 'HTTP 429 rate limit exceeded; Retry-After: 30';
  const classification = classifyScheduleFailure(err, { nowMs: now });
  assert.equal(classification.classification, 'rate_limit');
  assert.equal(classification.retryable, true);
  assert.equal(classification.retryAfterMs, 30_000);
  assert.equal(extractRetryAfterMs('throttled, retry after 45s', now), 45_000);

  const policy = normalizeScheduleRetryPolicy({ baseDelayMs: 1000, maxDelayMs: 60_000, jitterRatio: 0 });
  const honored = computeRetryDelayMs({ failedAttempt: 1, policy, rng: () => 0, retryAfterMs: 30_000 });
  assert.equal(honored.delayMs, 30_000, 'Retry-After raises the wait above the backoff');
  assert.equal(honored.retryAfterMs, 30_000);
  const bounded = computeRetryDelayMs({ failedAttempt: 1, policy, rng: () => 0, retryAfterMs: 3_600_000 });
  assert.equal(bounded.delayMs, 60_000, 'Retry-After is capped at maxDelayMs');
  assert.equal(bounded.cappedByMaxDelay, true);

  // An HTTP-date inside the error text also works.
  const dateText = `429 too many requests; Retry-After: ${new Date(now + 20_000).toUTCString()}`;
  assert.equal(extractRetryAfterMs(dateText, now), 20_000);
  // A huge numeric header is clamped, never turned into a multi-day wait.
  const huge = 'rate limit exceeded; Retry-After: 86400';
  const hugeDelay = computeRetryDelayMs({
    failedAttempt: 1, policy, rng: () => 0,
    retryAfterMs: classifyScheduleFailure(huge, { nowMs: now }).retryAfterMs,
  });
  assert.equal(hugeDelay.delayMs, policy.maxDelayMs);
});

test('S-03 classification: transient / rate_limit retryable; auth / approval / validation / permanent never', () => {
  const cases = [
    ['transient timeout', 'ETIMEDOUT: request timed out', 'transient', true],
    ['transient 503', 'HTTP 503 service unavailable', 'transient', true],
    ['rate limit 429', '429 Too Many Requests', 'rate_limit', true],
    ['rate limit Retry-After text', 'HTTP 429 rate limit exceeded; Retry-After: 30', 'rate_limit', true],
    ['auth 401', '401 Unauthorized: invalid api key', 'auth', false],
    ['auth 403', '403 Forbidden: permission denied', 'auth', false],
    ['auth expired credential', 'credential expired; sign-in required', 'auth', false],
    ['approval required', 'approval required for external write', 'approval', false],
    ['approval rejected', 'owner rejected the approval request', 'approval', false],
    ['approval revoked', 'the approval was revoked', 'approval', false],
    ['approval expired', 'approval expired', 'approval', false],
    ['validation 400', '400 Bad Request: invalid input', 'validation', false],
    ['validation 422', '422 unprocessable entity: field prompt is required', 'validation', false],
    ['validation config', 'schedule has no project target', 'validation', false],
    ['permanent 404', '404 not found', 'permanent', false],
    ['permanent unsupported', 'operation not supported on this resource', 'permanent', false],
    ['unknown (bounded retry)', 'synthetic worker failure', 'unknown', true],
  ];
  for (const [label, text, classification, retryable] of cases) {
    const got = classifyScheduleFailure(text);
    assert.equal(got.classification, classification, `${label}: ${JSON.stringify(got)}`);
    assert.equal(got.retryable, retryable, `${label} retryable`);
    assert.equal(retryDeadLetterReasonForClassification(got.classification),
      retryable ? null : `non_retryable_${got.classification}`, `${label} dead-letter reason`);
  }
  // Structured status/code/classification inputs are honoured as well.
  assert.equal(classifyScheduleFailure({ status: 429 }).classification, 'rate_limit');
  assert.equal(classifyScheduleFailure({ status: 401 }).classification, 'auth');
  assert.equal(classifyScheduleFailure({ status: 503 }).classification, 'transient');
  assert.equal(classifyScheduleFailure({ classification: 'permanent', message: 'x' }).classification, 'permanent');
  // Every classification is in the fixed vocabulary.
  for (const entry of cases) assert.ok(SCHEDULE_RETRY_CLASSIFICATIONS.includes(entry[2]));
});

test('S-03 circuit breaker state: closed -> open (cooldown) -> half_open -> closed', () => {
  assert.deepEqual(circuitBreakerState({ lastEventType: null, nowMs: 1000 }), { state: 'closed', openedUntilMs: null });
  const opened = SCHEDULE_RETRY_EVENTS.breakerOpened;
  const closed = SCHEDULE_RETRY_EVENTS.breakerClosed;
  assert.equal(circuitBreakerState({ lastEventType: opened, openedUntilMs: 5000, nowMs: 4999 }).state, 'open');
  assert.equal(circuitBreakerState({ lastEventType: opened, openedUntilMs: 5000, nowMs: 5000 }).state, 'half_open');
  assert.equal(circuitBreakerState({ lastEventType: opened, openedUntilMs: 5000, nowMs: 6000 }).state, 'half_open');
  assert.equal(circuitBreakerState({ lastEventType: closed, openedUntilMs: 5000, nowMs: 1000 }).state, 'closed');
  // A corrupt openedUntil fails closed (retries denied).
  assert.equal(circuitBreakerState({ lastEventType: opened, openedUntilMs: NaN, nowMs: 1000 }).state, 'open');
});

// V7 S-03 — schedule retry policy, failure classification and deterministic
// exponential backoff with jitter.
//
// PURE MODULE: no database, no timers, no network and no clock side effects.
// Every decision takes an explicit `nowMs` / injected RNG so the result is
// reproducible. ScheduleService owns persistence (schedule_events is the retry
// state store — no new migration) and ScheduleExecutor owns claiming.
//
// Safety model:
//   * a retry is a NEW attempt on the SAME occurrence with a persisted
//     `nextRetryAt` gate (`retry_scheduled` event); nothing can claim or
//     `beginRun` it before that instant;
//   * delay = baseDelayMs * multiplier^(failedAttempt-1), capped at maxDelayMs,
//     then jitter is applied only downward in [raw*(1-jitterRatio), raw];
//   * `Retry-After` (seconds, HTTP-date or a `Retry-After: N` error text) lifts
//     the delay to the server-directed wait, never above maxDelayMs;
//   * auth / approval / validation / permanent failures are NEVER retried
//     automatically;
//   * per-schedule/window retry budgets and a consecutive-failure circuit
//     breaker bound storms; exhausting either dead-letters the occurrence;
//   * unknown errors are treated as retryable-but-bounded (the historical
//     failure-policy behaviour): they still obey attempts, delay, budget and
//     breaker limits.
//
// This module never decides authorization: the ScheduleService only consults
// this file after it has already checked deleted / paused / approval state.

export const SCHEDULE_RETRY_DEFAULTS = Object.freeze({
  baseDelayMs: 30_000,
  multiplier: 2,
  maxDelayMs: 15 * 60_000,
  jitterRatio: 0.2,
  windowMs: 60 * 60_000,
  maxRetriesPerWindow: 10,
  circuitBreakerThreshold: 5,
  circuitBreakerCooldownMs: 5 * 60_000,
});

export const SCHEDULE_RETRY_POLICY_FIELDS = Object.freeze(Object.keys(SCHEDULE_RETRY_DEFAULTS));

export const SCHEDULE_RETRY_CLASSIFICATIONS = Object.freeze([
  'transient', 'rate_limit', 'auth', 'approval', 'validation', 'permanent', 'unknown',
]);
export const SCHEDULE_RETRY_RETRYABLE_CLASSIFICATIONS = Object.freeze(['transient', 'rate_limit', 'unknown']);

// Fixed dead-letter reason vocabulary (persisted in `retry_dead_lettered` detail.reason).
export const SCHEDULE_RETRY_DEAD_LETTER_REASONS = Object.freeze([
  'attempts_exhausted',
  'retry_budget_exhausted',
  'circuit_breaker_open',
  'non_retryable_auth',
  'non_retryable_approval',
  'non_retryable_validation',
  'non_retryable_permanent',
  'external_write',
  'approval_required',
]);

// Persisted retry state lives in the existing append-only schedule_events
// ledger (migration 0067). No new table/column is required.
export const SCHEDULE_RETRY_EVENTS = Object.freeze({
  policySet: 'retry_policy_set',
  scheduled: 'retry_scheduled',
  queued: 'retry_queued', // legacy event kept for existing readers/tests
  suppressed: 'retry_suppressed',
  exhausted: 'retries_exhausted', // legacy event kept for existing readers/tests
  deadLettered: 'retry_dead_lettered',
  cancelled: 'retry_cancelled',
  recovered: 'retry_recovered',
  breakerOpened: 'circuit_breaker_opened',
  breakerHalfOpen: 'circuit_breaker_half_open',
  breakerClosed: 'circuit_breaker_closed',
});

const invalid = (message, field) => {
  const error = new TypeError(message);
  error.code = 'schedules/invalid-retry-policy';
  if (field) error.field = field;
  return error;
};
const isPlainRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const BOUNDS = Object.freeze({
  baseDelayMs: { min: 1, max: 86_400_000, integer: true },
  multiplier: { min: 1, max: 100, integer: false },
  maxDelayMs: { min: 1, max: 7 * 86_400_000, integer: true },
  jitterRatio: { min: 0, max: 1, integer: false },
  windowMs: { min: 1, max: 30 * 86_400_000, integer: true },
  maxRetriesPerWindow: { min: 0, max: 10_000, integer: true },
  circuitBreakerThreshold: { min: 1, max: 10_000, integer: true },
  circuitBreakerCooldownMs: { min: 1, max: 86_400_000, integer: true },
});

/**
 * Validate + normalize a retry policy. `base` is an already-normalized policy
 * (or omitted => SCHEDULE_RETRY_DEFAULTS). Unknown fields are rejected so a
 * typo can never silently disable a guard. Throws TypeError with
 * `.code='schedules/invalid-retry-policy'` and `.field` on bad input.
 */
export function normalizeScheduleRetryPolicy(input, base = SCHEDULE_RETRY_DEFAULTS) {
  const source = input === undefined || input === null ? {} : input;
  if (!isPlainRecord(source)) {
    throw invalid('retryPolicy must be an object', 'retryPolicy');
  }
  const out = { ...(base ?? SCHEDULE_RETRY_DEFAULTS) };
  for (const key of Object.keys(source)) {
    if (!SCHEDULE_RETRY_POLICY_FIELDS.includes(key)) {
      throw invalid(`retryPolicy.${key} is not a supported field`, `retryPolicy.${key}`);
    }
    out[key] = source[key];
  }
  for (const field of SCHEDULE_RETRY_POLICY_FIELDS) {
    const value = out[field];
    const bound = BOUNDS[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw invalid(`retryPolicy.${field} must be a finite number`, `retryPolicy.${field}`);
    }
    if (bound.integer && !Number.isInteger(value)) {
      throw invalid(`retryPolicy.${field} must be an integer`, `retryPolicy.${field}`);
    }
    if (value < bound.min || value > bound.max) {
      throw invalid(`retryPolicy.${field} must be between ${bound.min} and ${bound.max}`, `retryPolicy.${field}`);
    }
  }
  if (out.maxDelayMs < out.baseDelayMs) {
    throw invalid('retryPolicy.maxDelayMs must be >= retryPolicy.baseDelayMs', 'retryPolicy.maxDelayMs');
  }
  return Object.freeze(out);
}

/** True when the normalized policy equals the built-in defaults. */
export function isDefaultScheduleRetryPolicy(policy) {
  return SCHEDULE_RETRY_POLICY_FIELDS.every((key) => policy?.[key] === SCHEDULE_RETRY_DEFAULTS[key]);
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

const RE_AUTH = /\b(?:401|403)\b|unauthori[sz]ed|unauthenticated|not authenticated|authentication (?:failed|required|error)|forbidden|permission denied|access denied|invalid (?:api[-_ ]?key|credentials?|token)|(?:credentials?|api[-_ ]?key|token|session) (?:has )?(?:expired|invalid|revoked|missing)|(?:missing|invalid|expired) (?:api[-_ ]?key|credentials?|token)|auth(?:entication|orization)?[_ -]?(?:failed|failure|required|denied|error)|login required|sign[-_ ]?in required/i;
const RE_APPROVAL = /approval[_ -]?(?:required|rejected|revoked|denied|expired|invalid|missing|consumed|pending|failed|not[_ -]?granted)|\brequires?[_ -]?approval\b|\bnot approved\b|\bunapproved\b|owner rejected|rejected by (?:the )?owner|approval request (?:rejected|denied|revoked|expired)|\bapproval\b.{0,30}\b(?:rejected|denied|revoked|expired|required|missing)\b/i;
const RE_VALIDATION = /\b(?:400|422)\b|validation|invalid[_ -]?(?:input|argument|arguments|request|payload|parameter|parameters|schema|config|configuration|field|value|format|json)|schema (?:error|validation)|unprocessable|bad request|malformed|missing required|required (?:field|property)|field .{0,30}(?:is )?required|type error|syntax error|must be (?:a|an|one of|between|at least|at most)|no project(?:[_ -]?id)?(?:_?target)?|project[-_ ]target[-_ ]invalid|unique constraint|constraint failed|idempotency key conflict|not valid/i;
const RE_PERMANENT = /\b(?:404|405|410|451|501)\b|not found|does not exist|no such (?:file|directory|project|prompt|record|resource)|not supported|unsupported|not implemented|permanent|non[-_ ]?retryable|cannot be retried|deprecated|\bgone\b|moved permanently/i;
const RE_TRANSIENT = /\b(?:408|409|425|500|502|503|504|529)\b|timeout|timed out|temporar|transient|unavailable|try again|connection (?:reset|refused|closed|aborted|error)|network (?:error|failure|unreachable|timeout)|socket|reset by peer|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|overloaded|too busy|resource (?:busy|exhausted)|stale schedule run claim|stale claim|lease (?:expired|lost)/i;
const RE_RATE_LIMIT = /\b429\b|rate[-_ ]?limit|too many requests|throttl|quota (?:exceeded|exhausted)|retry[-_ ]?after\s*[:=]?\s*/i;

const HTTP_STATUS_CLASS = new Map([
  [400, 'validation'], [422, 'validation'], [401, 'auth'], [403, 'auth'],
  [404, 'permanent'], [405, 'permanent'], [410, 'permanent'], [451, 'permanent'], [501, 'permanent'],
  [408, 'transient'], [409, 'transient'], [425, 'transient'], [429, 'rate_limit'],
  [500, 'transient'], [502, 'transient'], [503, 'transient'], [504, 'transient'], [529, 'transient'],
]);

function errorStatus(error) {
  if (!error || typeof error !== 'object') return null;
  for (const candidate of [error.status, error.httpStatus, error.statusCode, error.response?.status]) {
    const value = Number(candidate);
    if (Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  return null;
}

function errorText(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    return [
      error.code, error.status, error.httpStatus, error.name, error.message,
      error.cause?.message, error.detail, error.reason,
    ].filter((value) => value !== undefined && value !== null && value !== '').map(String).join(' ');
  }
  return String(error ?? '');
}

/** Extract a retry-after header-ish value: seconds number, duration text or HTTP-date. */
export function parseRetryAfterRaw(value, nowMs = null) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * 1000);
  }
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000);
  const duration = /^(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)$/i.exec(raw);
  if (duration) {
    const amount = Number(duration[1]);
    const unit = duration[2].toLowerCase();
    const factor = unit.startsWith('ms') ? 1
      : (unit === 's' || unit.startsWith('sec') ? 1000
        : (unit === 'm' || unit.startsWith('min') ? 60_000 : 3_600_000));
    return Math.round(amount * factor);
  }
  const at = Date.parse(raw);
  if (Number.isFinite(at)) {
    if (!Number.isFinite(nowMs)) return null;
    return Math.max(0, at - nowMs);
  }
  return null;
}

/**
 * Clamp a parsed Retry-After wait to [0, maxDelayMs]. Returns null when the
 * value is absent/unparseable. maxDelayMs <= 0 forces 0.
 */
export function clampRetryAfterMs(value, maxDelayMs = Infinity) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const ceiling = Number.isFinite(maxDelayMs) ? Math.max(0, maxDelayMs) : Infinity;
  return Math.max(0, Math.min(Math.round(value), ceiling));
}

/** Find a Retry-After value on a structured error or inside its error text. */
export function extractRetryAfterMs(error, nowMs = null) {
  if (error && typeof error === 'object') {
    const candidates = [
      error.retryAfterMs, error.retryAfter,
      error.headers?.['retry-after'], error.headers?.['Retry-After'],
      error.response?.headers?.['retry-after'], error.response?.headers?.['Retry-After'],
    ];
    for (const candidate of candidates) {
      if (candidate === undefined || candidate === null || candidate === '') continue;
      const parsed = parseRetryAfterRaw(candidate, nowMs);
      if (parsed !== null) return parsed;
    }
  }
  const text = errorText(error);
  const header = /retry[-_ ]?after\s*[:=]?\s*([^\r\n;]+)/i.exec(text);
  if (header) {
    const parsed = parseRetryAfterRaw(header[1].trim(), nowMs);
    if (parsed !== null) return parsed;
  }
  return null;
}

/**
 * Classify one failure. Returns a fixed classification, whether automatic
 * retry is allowed for it, and the parsed (unclamped) Retry-After wait if any.
 * Text+status heuristics are deliberately conservative on the three families
 * the founder banned from automatic retry (auth, approval, validation).
 */
export function classifyScheduleFailure(error, { nowMs = null } = {}) {
  const text = errorText(error);
  const status = errorStatus(error);
  const explicit = (error && typeof error === 'object' && typeof error.classification === 'string')
    ? error.classification : null;
  const retryAfterMs = extractRetryAfterMs(error, nowMs);
  let classification = null;
  if (explicit && SCHEDULE_RETRY_CLASSIFICATIONS.includes(explicit) && explicit !== 'unknown') {
    classification = explicit;
  }
  if (!classification) {
    if (status === 429 || RE_RATE_LIMIT.test(text)) classification = 'rate_limit';
    else if (RE_APPROVAL.test(text)) classification = 'approval';
    else if (status === 401 || status === 403 || RE_AUTH.test(text)) classification = 'auth';
    else if (status === 400 || status === 422 || RE_VALIDATION.test(text)) classification = 'validation';
    else if (HTTP_STATUS_CLASS.get(status) === 'permanent' || RE_PERMANENT.test(text)) classification = 'permanent';
    else if (HTTP_STATUS_CLASS.get(status) === 'transient' || RE_TRANSIENT.test(text)) classification = 'transient';
    else classification = 'unknown';
  }
  return {
    classification,
    retryable: SCHEDULE_RETRY_RETRYABLE_CLASSIFICATIONS.includes(classification),
    retryAfterMs,
    errorClass: typeof error?.code === 'string' && error.code ? error.code.slice(0, 120) : null,
  };
}

/** Dead-letter reason for a non-retryable classification (null when retryable). */
export function retryDeadLetterReasonForClassification(classification) {
  if (SCHEDULE_RETRY_RETRYABLE_CLASSIFICATIONS.includes(classification)) return null;
  return `non_retryable_${classification}`;
}

// ---------------------------------------------------------------------------
// Delay calculation
// ---------------------------------------------------------------------------

function jitterSample(rng) {
  let raw;
  try { raw = typeof rng === 'function' ? rng() : Math.random(); } catch { raw = 0; }
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Delay before retry #`failedAttempt` (i.e. after attempt N failed, the next
 * attempt is N+1).
 *
 *   exponentialMs = min(maxDelayMs, baseDelayMs * multiplier^(failedAttempt-1))
 *   jitteredMs    = round(exponentialMs * (1 - jitterRatio + jitterRatio * rng()))
 *   delayMs       = min(maxDelayMs, max(jitteredMs, retryAfterMs ?? 0))
 *
 * Bounds: 1 <= delayMs <= maxDelayMs; lower bound of the unclamped exponential
 * is round(exponentialMs * (1 - jitterRatio)). `Retry-After` can only raise the
 * wait (up to maxDelayMs), never shorten the exponential backoff.
 */
export function computeRetryDelayMs({ failedAttempt, policy = SCHEDULE_RETRY_DEFAULTS, rng = Math.random, retryAfterMs = null } = {}) {
  const normalized = normalizeScheduleRetryPolicy(policy);
  if (!Number.isInteger(failedAttempt) || failedAttempt < 1) {
    throw invalid('failedAttempt must be a positive integer', 'failedAttempt');
  }
  let exponentialMs = normalized.baseDelayMs;
  for (let step = 1; step < failedAttempt; step += 1) {
    exponentialMs = Math.min(normalized.maxDelayMs, exponentialMs * normalized.multiplier);
  }
  exponentialMs = Math.min(normalized.maxDelayMs, Math.max(normalized.baseDelayMs, exponentialMs));
  const sample = jitterSample(rng);
  const floor = 1 - normalized.jitterRatio + normalized.jitterRatio * sample;
  const jitteredMs = Math.max(1, Math.round(exponentialMs * floor));
  const boundedJitter = Math.max(1, Math.min(jitteredMs, normalized.maxDelayMs));
  let delayMs = boundedJitter;
  let retryAfterBoundedMs = null;
  if (retryAfterMs !== null && retryAfterMs !== undefined && Number.isFinite(Number(retryAfterMs))) {
    retryAfterBoundedMs = clampRetryAfterMs(Number(retryAfterMs), normalized.maxDelayMs);
    delayMs = Math.max(delayMs, retryAfterBoundedMs);
  }
  delayMs = Math.max(1, Math.min(Math.round(delayMs), normalized.maxDelayMs));
  return {
    delayMs,
    exponentialMs: Math.round(exponentialMs),
    jitterSample: sample,
    jitteredMs: boundedJitter,
    retryAfterMs: retryAfterBoundedMs,
    cappedByMaxDelay: exponentialMs >= normalized.maxDelayMs || delayMs >= normalized.maxDelayMs,
    policy: normalized,
  };
}

// ---------------------------------------------------------------------------
// Circuit breaker transition helpers (pure; persistence is the service's job)
// ---------------------------------------------------------------------------

/**
 * Derive breaker state from the latest persisted breaker event:
 *   'closed'    — no breaker event (or the latest is circuit_breaker_closed)
 *   'open'      — latest is circuit_breaker_opened and now < openedUntil
 *   'half_open' — latest is circuit_breaker_opened and now >= openedUntil
 */
export function circuitBreakerState({ lastEventType = null, openedUntilMs = null, nowMs } = {}) {
  if (lastEventType !== SCHEDULE_RETRY_EVENTS.breakerOpened) {
    return { state: 'closed', openedUntilMs: null };
  }
  if (!Number.isFinite(openedUntilMs) || !Number.isFinite(nowMs) || nowMs < openedUntilMs) {
    return { state: 'open', openedUntilMs: Number.isFinite(openedUntilMs) ? openedUntilMs : null };
  }
  return { state: 'half_open', openedUntilMs };
}

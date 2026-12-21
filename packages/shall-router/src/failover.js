// Pure, deterministic failover policy building blocks.
//
// This module deliberately does not dispatch work, persist state, sleep, set
// timers, inspect the clock, or rotate accounts. It classifies observed
// provider signals, gates alternatives against the $0 / privacy policy, and
// returns decisions plus explainable evidence for a caller to act on.

export const PROVIDER_STATES = Object.freeze([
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

export const PROVIDER_STATE_SET = Object.freeze(new Set(PROVIDER_STATES));
export const CLASSIFICATIONS = Object.freeze([
  'public',
  'internal',
  'confidential',
  'highly_confidential',
  'restricted',
]);
export const LOCAL_ONLY_CLASSIFICATIONS = Object.freeze([
  'confidential',
  'highly_confidential',
  'restricted',
]);
export const ALLOWED_COST_CLASSES = Object.freeze(['A', 'B']);
export const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_FAILURE_THRESHOLD = 3;
export const DEFAULT_LOAD_WEIGHT = 0.1;

const STATE_LOOKUP = new Set(PROVIDER_STATES);
const CLASSIFICATION_LOOKUP = new Set(CLASSIFICATIONS);
const LOCAL_ONLY_LOOKUP = new Set(LOCAL_ONLY_CLASSIFICATIONS);
const COST_CLASS_LOOKUP = new Set(ALLOWED_COST_CLASSES);

const STATE_BEHAVIOR = Object.freeze({
  available: Object.freeze({
    retryable: false,
    handoffRecommended: false,
    reason: 'provider is available; no failure is present',
  }),
  busy: Object.freeze({
    retryable: true,
    handoffRecommended: true,
    reason: 'provider reported busy or overloaded capacity; retry later or hand off under policy',
  }),
  degraded: Object.freeze({
    retryable: true,
    handoffRecommended: true,
    reason: 'provider reported degraded or failing runtime behavior',
  }),
  rate_limited: Object.freeze({
    retryable: true,
    handoffRecommended: true,
    reason: 'provider reported rate limiting (429); respect provider retry terms and do not rotate accounts',
  }),
  quota_exhausted: Object.freeze({
    retryable: false,
    handoffRecommended: true,
    reason: 'provider reported exhausted quota or a usage limit; no paid fallback or account rotation',
  }),
  subscription_expired: Object.freeze({
    retryable: false,
    handoffRecommended: true,
    reason: 'provider reported an expired subscription; renewal or an eligible alternative is required',
  }),
  auth_required: Object.freeze({
    retryable: false,
    handoffRecommended: true,
    reason: 'provider requires authentication (401 or not logged in); do not rotate accounts',
  }),
  offline: Object.freeze({
    retryable: true,
    handoffRecommended: true,
    reason: 'provider is unreachable because of a network or offline condition',
  }),
  disabled: Object.freeze({
    retryable: false,
    handoffRecommended: true,
    reason: 'provider, account, or service is disabled or revoked',
  }),
  unknown: Object.freeze({
    retryable: false,
    handoffRecommended: false,
    reason: 'no reliable failure signal matched; state remains unknown (not guessed)',
  }),
});

const RESET_PARSE_STATES = new Set([
  'busy',
  'degraded',
  'rate_limited',
  'quota_exhausted',
  'offline',
]);

const UNIT_TO_MS = Object.freeze({
  ms: 1,
  msec: 1,
  msecs: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
});

const SUBSCRIPTION_EXPIRED_RE = /\b(?:subscription|plan|membership)\b.{0,30}\b(?:has\s+expired|is\s+expired|expired|lapsed|inactive)\b|\b(?:expired|inactive|lapsed)\s+(?:subscription|plan|membership)\b|\bsubscription[_ -]?expired\b/i;
const DISABLED_RE = /\b(?:provider|account|service|model|access|subscription)\b.{0,25}\b(?:has\s+been\s+|is\s+|was\s+)?(?:disabled|revoked|suspended|deactivated)\b|\b(?:disabled|revoked|suspended|deactivated)\s+(?:provider|account|service|model|access)\b|\b(?:provider|account)[_ -]?(?:disabled|revoked|suspended|deactivated)\b/i;
const AUTH_RE = /\b(?:not\s+logged\s+in|not\s+authenticated|login\s+required|authentication\s+required|auth(?:entication)?\s+failed|please\s+(?:log\s*in|sign\s*in)|unauthorized|invalid\s+(?:api\s+key|token|credentials?)|token\s+(?:expired|invalid))\b|\b401\b/i;
const QUOTA_RE = /\b(?:quota|usage|allowance|credits?)\b.{0,40}\b(?:exhausted|exceeded|depleted|reached|limit(?:\s+reached)?|used\s+up|out)\b|\b(?:exceeded|exhausted|depleted|reached|used\s+up)\b.{0,20}\b(?:quota|usage|allowance|credits?)\b|\b(?:insufficient_quota|quota_exhausted|usage_limit(?:_reached)?|billing_hard_limit_reached)\b|\b(?:out\s+of|no)\s+(?:quota|credits?|usage)\b|\byou(?:'ve|\s+have)\s+(?:hit|reached)\s+(?:your|the)\s+(?:quota|usage|allowance|credit)\b/i;
const RATE_LIMIT_RE = /\brate[\s_-]?limit(?:ed|ing|s)?\b|\btoo\s+many\s+requests\b|\bthrottl(?:e|ed|ing)\b|\b429\b/i;
const CONTEXT_LENGTH_RE = /\bcontext(?:_|\s+)(?:length|window)\b.{0,30}\b(?:exceeded|exceed|too\s+long|overflow(?:ed)?)\b|\b(?:exceeded|exceeds|over)\b.{0,25}\bcontext(?:_|\s+)(?:length|window)\b|\bcontext_length_exceeded\b|\bmaximum\s+context\s+length\b|\bprompt\s+is\s+too\s+long\b|\binput\s+(?:is\s+)?too\s+long\b|\bcontext\s+overflow\b|\btoken\s+limit\s+exceeded\b/i;
const MEMORY_PRESSURE_RE = /\bout\s+of\s+memory\b|\bOOMKilled\b|\bOOMKiller\b|\bOOM\b|\bmemory\s+pressure\b|\binsufficient\s+memory\b|\bcannot\s+allocate\s+memory\b|\bheap\s+(?:exhausted|out\s+of\s+memory)\b|\bMemoryError\b|\ballocation\s+failed\b/i;
const RUNTIME_CRASH_RE = /\bruntime\s+crash(?:ed)?\b|\bprocess\s+(?:crashed|killed)\b|\b(?:segmentation\s+fault|segfault|core\s+dumped)\b|\b(?:SIGSEGV|SIGABRT|SIGBUS|SIGILL|SIGFPE|SIGKILL)\b|\bENOENT\b|\bexit(?:ed)?\s+(?:with\s+)?(?:code\s+)?(?:124|137)\b/i;
const OFFLINE_RE = /\boffline\b|\bnetwork\s+(?:is\s+)?(?:unavailable|unreachable|down|error|failure)\b|\bno\s+(?:internet|network|connectivity)\b|\bconnection\s+(?:refused|reset|closed|timed\s*out|failed)\b|\bcould\s+not\s+resolve\s+host\b|\bDNS\s+(?:lookup\s+)?fail(?:ed|ure)\b|\bfetch\s+failed\b|\bsocket\s+hang\s+up\b|\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT)\b/i;
const BUSY_RE = /\b(?:provider|server|service|resource|model|backend|system)\b.{0,15}\b(?:is\s+)?(?:busy|overloaded|at\s+capacity)\b|\b(?:temporarily|currently)\s+(?:busy|unavailable|overloaded)\b|\boverloaded\b|\b503\s+service\s+unavailable\b|\bHTTP(?:\/\d(?:\.\d)?)?\s+503\b/i;
const CRASH_SIGNALS = new Set(['SIGKILL', 'SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE']);

function normalizeEnum(value) {
  return typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[\s-]+/g, '_')
    : '';
}

function normalizeState(value) {
  const state = normalizeEnum(value);
  return STATE_LOOKUP.has(state) ? state : null;
}

function normalizeClassification(value) {
  const classification = normalizeEnum(value);
  return CLASSIFICATION_LOOKUP.has(classification) ? classification : null;
}

function normalizeCostClass(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function normalizeExitCode(exitCode) {
  if (Number.isInteger(exitCode)) return exitCode;
  if (typeof exitCode === 'string' && /^-?\d+$/.test(exitCode.trim())) {
    return Number(exitCode.trim());
  }
  return null;
}

function textOf(output) {
  if (output == null) return '';
  if (typeof output === 'string') return output;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(output)) return output.toString('utf8');
  if (output instanceof Error) return `${output.message ?? ''}\n${output.stack ?? ''}`;
  if (typeof output === 'object') {
    try { return JSON.stringify(output); } catch { return ''; }
  }
  return String(output);
}

function requireFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  return value;
}

function requireNonNegativeNumber(value, name) {
  requireFiniteNumber(value, name);
  if (value < 0) throw new RangeError(`${name} must be non-negative`);
  return value;
}

function requirePositiveNumber(value, name) {
  requireFiniteNumber(value, name);
  if (value <= 0) throw new RangeError(`${name} must be positive`);
  return value;
}

function requireNonNegativeInteger(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

function requirePositiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function makeFailure(state, reason, retryable, handoffRecommended, retryAfterMs) {
  const result = { state, retryable, handoffRecommended, reason };
  if (retryAfterMs !== undefined) result.retryAfterMs = retryAfterMs;
  return result;
}

function unitFactor(unit) {
  if (!unit) return null;
  return UNIT_TO_MS[unit.toLowerCase()] ?? null;
}

function parseNumericDuration(value, defaultUnit) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    const factor = unitFactor(defaultUnit);
    return factor == null ? null : Math.round(value * factor);
  }
  if (typeof value !== 'string') return null;
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(value);
  if (!match) return null;
  const factor = unitFactor(match[2] || defaultUnit);
  if (factor == null) return null;
  return Math.round(Number(match[1]) * factor);
}

function parseTimestampDelta(value, nowMs) {
  if (nowMs == null) return null;
  let timestampMs = null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    timestampMs = value >= 1e12 ? value : value * 1000;
  } else if (typeof value === 'string') {
    const text = value.trim().replace(/[),.;\]]+$/, '');
    if (/^\d+(?:\.\d+)?$/.test(text)) {
      const numeric = Number(text);
      timestampMs = numeric >= 1e12 ? numeric : numeric * 1000;
    } else {
      // Only parse timezone-qualified dates. Local-time guesses are not honest.
      if (!/(?:Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC))\s*$/i.test(text)) return null;
      const parsed = Date.parse(text);
      if (!Number.isFinite(parsed)) return null;
      timestampMs = parsed;
    }
  } else {
    return null;
  }
  return Math.max(0, Math.round(timestampMs - nowMs));
}

function scanJsonForRetryAfter(value, nowMs, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = scanJsonForRetryAfter(item, nowMs, depth + 1);
      if (found != null) return found;
    }
    return null;
  }
  for (const [key, entry] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    let found = null;
    if (normalizedKey === 'retryafterms' || normalizedKey === 'retryaftermilliseconds') {
      found = parseNumericDuration(entry, 'ms');
    } else if (
      normalizedKey === 'retryafter' ||
      normalizedKey === 'retryafterseconds' ||
      normalizedKey === 'retryafterdelay'
    ) {
      found = parseNumericDuration(entry, 's');
      if (found == null) found = parseTimestampDelta(entry, nowMs);
    } else if (
      normalizedKey === 'resetsat' ||
      normalizedKey === 'resetat' ||
      normalizedKey === 'resettime' ||
      normalizedKey === 'retryat' ||
      normalizedKey === 'retrytime'
    ) {
      found = parseTimestampDelta(entry, nowMs);
    } else if (
      normalizedKey === 'resetsinseconds' ||
      normalizedKey === 'resetinseconds' ||
      normalizedKey === 'resetsin' ||
      normalizedKey === 'resetin' ||
      normalizedKey === 'resetafter'
    ) {
      found = parseNumericDuration(entry, 's');
    }
    if (found != null) return found;
    const nested = scanJsonForRetryAfter(entry, nowMs, depth + 1);
    if (nested != null) return nested;
  }
  return null;
}

/**
 * Extract only an explicitly stated delay. There is no default delay: callers
 * get no retryAfterMs when the provider did not say one reliably.
 */
function extractRetryAfterMs(text, now) {
  const source = typeof text === 'string' ? text : '';
  if (!source.trim()) return undefined;
  const nowMs = Number.isFinite(now) ? now : null;

  try {
    const parsed = JSON.parse(source.trim());
    const fromJson = scanJsonForRetryAfter(parsed, nowMs);
    if (fromJson != null) return fromJson;
  } catch {
    // Plain text is handled below.
  }

  let match = /\bretry[-_ ]?after\b\s*[:=]\s*["']?(\d+(?:\.\d+)?)\s*([a-z]*)/i.exec(source);
  if (match) {
    const factor = unitFactor(match[2] || 's');
    if (factor != null) return Math.round(Number(match[1]) * factor);
  }

  match = /\bretry[-_ ]?after\b\s*[:=]\s*["']?([^\r\n"']+)/i.exec(source);
  if (match) {
    const fromDate = parseTimestampDelta(match[1], nowMs);
    if (fromDate != null) return fromDate;
  }

  match = /\b(?:retry|try\s+again|resets?|reset|available(?:\s+again)?)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i.exec(source);
  if (match) {
    const factor = unitFactor(match[2]);
    if (factor != null) return Math.round(Number(match[1]) * factor);
  }

  match = /\b(?:reset(?:s)?|retry)\b[^\r\n]{0,35}?\bat\s+(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2}|\s+(?:UTC|GMT)))/i.exec(source);
  if (match) {
    const fromIso = parseTimestampDelta(match[1], nowMs);
    if (fromIso != null) return fromIso;
  }

  match = /\b(?:reset(?:s)?|retry)\b[^\r\n]{0,25}?\bat\s+(\d{10,13})\b/i.exec(source);
  if (match) {
    const fromEpoch = parseTimestampDelta(Number(match[1]), nowMs);
    if (fromEpoch != null) return fromEpoch;
  }

  return undefined;
}

/**
 * Classify a provider failure from observed evidence only.
 *
 * `provider` is accepted as context but intentionally never changes mapping:
 * provider-specific folklore must not cause guessed states or account rotation.
 * An absolute reset timestamp is converted only when `now` (epoch ms) is given.
 */
export function classifyProviderFailure({ state, exitCode, output, signal, provider, now } = {}) {
  void provider;
  const explicitState = normalizeState(state);
  const text = textOf(output);
  const code = normalizeExitCode(exitCode);
  const normalizedSignal = typeof signal === 'string' ? signal.trim().toUpperCase() : '';
  const reset = (value) => (RESET_PARSE_STATES.has(value) ? extractRetryAfterMs(text, now) : undefined);

  if (explicitState && explicitState !== 'unknown') {
    const behavior = STATE_BEHAVIOR[explicitState];
    return makeFailure(
      explicitState,
      behavior.reason,
      behavior.retryable,
      behavior.handoffRecommended,
      reset(explicitState),
    );
  }

  if (SUBSCRIPTION_EXPIRED_RE.test(text)) {
    return makeFailure('subscription_expired', STATE_BEHAVIOR.subscription_expired.reason, false, true);
  }
  if (DISABLED_RE.test(text)) {
    return makeFailure('disabled', STATE_BEHAVIOR.disabled.reason, false, true);
  }
  if (AUTH_RE.test(text)) {
    return makeFailure('auth_required', STATE_BEHAVIOR.auth_required.reason, false, true);
  }
  if (QUOTA_RE.test(text)) {
    return makeFailure(
      'quota_exhausted',
      STATE_BEHAVIOR.quota_exhausted.reason,
      false,
      true,
      reset('quota_exhausted'),
    );
  }
  if (RATE_LIMIT_RE.test(text)) {
    return makeFailure(
      'rate_limited',
      STATE_BEHAVIOR.rate_limited.reason,
      true,
      true,
      reset('rate_limited'),
    );
  }
  if (CONTEXT_LENGTH_RE.test(text)) {
    return makeFailure(
      'degraded',
      'request exceeded the model context window; retry with a different model or larger context capacity rather than the same request',
      false,
      true,
      reset('degraded'),
    );
  }
  if (MEMORY_PRESSURE_RE.test(text)) {
    return makeFailure(
      'degraded',
      'local memory pressure or an out-of-memory condition was observed',
      true,
      true,
      reset('degraded'),
    );
  }
  if (RUNTIME_CRASH_RE.test(text)) {
    return makeFailure(
      'degraded',
      'runtime crash or termination was observed (exit 124/137, crash signal, or missing executable/ENOENT)',
      true,
      true,
      reset('degraded'),
    );
  }
  if (OFFLINE_RE.test(text)) {
    return makeFailure('offline', STATE_BEHAVIOR.offline.reason, true, true, reset('offline'));
  }
  if (BUSY_RE.test(text)) {
    return makeFailure('busy', STATE_BEHAVIOR.busy.reason, true, true, reset('busy'));
  }
  if (code === 124 || code === 137 || CRASH_SIGNALS.has(normalizedSignal)) {
    return makeFailure(
      'degraded',
      'runtime crash or termination was observed (exit 124/137, crash signal, or missing executable/ENOENT)',
      true,
      true,
    );
  }

  let reason;
  if (text.trim()) {
    reason = 'provider output was ambiguous; no reliable failure pattern matched (state remains unknown)';
  } else if (code != null) {
    reason = 'exit code alone is not a reliable failure classification (state remains unknown)';
  } else if (normalizedSignal) {
    reason = 'signal alone is not a reliable runtime-crash classification (state remains unknown)';
  } else {
    reason = 'no reliable failure signal was observed (state remains unknown)';
  }
  return makeFailure('unknown', reason, false, false);
}

/**
 * Deterministic exponential backoff. `attempt` is a zero-based retry index:
 * 0 -> baseMs, 1 -> 2 * baseMs, and so on, capped at maxMs.
 *
 * With no jitter the result is exact. A numeric jitter fraction or a zero-arg
 * function returning a fraction in [0, 1] opts into full jitter:
 * floor(cappedDelay * fraction). The function itself never calls Math.random.
 */
export function backoffDelay(attempt, { baseMs = 1000, maxMs = 60_000, jitter } = {}) {
  requireNonNegativeInteger(attempt, 'attempt');
  requirePositiveNumber(baseMs, 'baseMs');
  requirePositiveNumber(maxMs, 'maxMs');
  const capped = Math.min(maxMs, baseMs * (2 ** attempt));
  if (jitter === undefined || jitter === null) return capped;

  let fraction;
  if (typeof jitter === 'function') {
    fraction = jitter();
  } else if (typeof jitter === 'number') {
    fraction = jitter;
  } else {
    throw new TypeError('jitter must be a number in [0, 1] or a function returning one');
  }
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    throw new RangeError('jitter fraction must be a finite number between 0 and 1');
  }
  return Math.floor(capped * fraction);
}

function normalizeBreakerOptions({ failureThreshold = DEFAULT_FAILURE_THRESHOLD, cooldownMs = DEFAULT_COOLDOWN_MS } = {}) {
  requirePositiveInteger(failureThreshold, 'failureThreshold');
  requireNonNegativeNumber(cooldownMs, 'cooldownMs');
  return { failureThreshold, cooldownMs };
}

/**
 * Pure circuit-breaker state. `failures` is the current consecutive failure
 * count and `openedAt` is when the circuit opened (or null if it never did).
 * At/after the cooldown the circuit is half-open and exactly a probe is due.
 */
export function circuitState({
  failures = 0,
  openedAt = null,
  now,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  failureThreshold = DEFAULT_FAILURE_THRESHOLD,
} = {}) {
  requireNonNegativeInteger(failures, 'failures');
  const options = normalizeBreakerOptions({ failureThreshold, cooldownMs });

  if (failures < options.failureThreshold) {
    return {
      state: 'closed',
      probe: false,
      allowRequest: true,
      failures,
      failureThreshold: options.failureThreshold,
      openedAt: null,
      nextProbeAt: null,
      retryAfterMs: 0,
    };
  }

  if (openedAt === null || openedAt === undefined) {
    // The threshold is reached, but no open timestamp was recorded. Do not
    // invent one or pretend cooldown has elapsed.
    return {
      state: 'open',
      probe: false,
      allowRequest: false,
      failures,
      failureThreshold: options.failureThreshold,
      openedAt: null,
      nextProbeAt: null,
      retryAfterMs: null,
    };
  }

  requireFiniteNumber(openedAt, 'openedAt');
  requireFiniteNumber(now, 'now');
  const nextProbeAt = openedAt + options.cooldownMs;
  if (now >= nextProbeAt) {
    return {
      state: 'half_open',
      probe: true,
      allowRequest: true,
      failures,
      failureThreshold: options.failureThreshold,
      openedAt,
      nextProbeAt,
      retryAfterMs: 0,
    };
  }
  return {
    state: 'open',
    probe: false,
    allowRequest: false,
    failures,
    failureThreshold: options.failureThreshold,
    openedAt,
    nextProbeAt,
    retryAfterMs: Math.max(0, nextProbeAt - now),
  };
}

/**
 * Small stateful convenience wrapper around circuitState. All times are
 * supplied by the caller; no clock or timer is read here.
 */
export class CircuitBreaker {
  #failureThreshold;
  #cooldownMs;
  #failures = 0;
  #openedAt = null;

  constructor(options = {}) {
    const normalized = normalizeBreakerOptions(options);
    this.#failureThreshold = normalized.failureThreshold;
    this.#cooldownMs = normalized.cooldownMs;
  }

  get failures() { return this.#failures; }
  get openedAt() { return this.#openedAt; }

  snapshot(now) {
    return circuitState({
      failures: this.#failures,
      openedAt: this.#openedAt,
      now,
      failureThreshold: this.#failureThreshold,
      cooldownMs: this.#cooldownMs,
    });
  }

  recordFailure(now) {
    requireFiniteNumber(now, 'now');
    this.#failures += 1;
    if (this.#failures >= this.#failureThreshold) this.#openedAt = now;
    return this.snapshot(now);
  }

  recordSuccess() {
    this.#failures = 0;
    this.#openedAt = null;
    return this.snapshot();
  }
}

function normalizeFailureForPolicy(failure, now) {
  if (!failure || typeof failure !== 'object') return classifyProviderFailure({});
  const state = normalizeState(failure.state);
  if (!state) {
    const inferred = classifyProviderFailure({
      state: failure.state,
      exitCode: failure.exitCode,
      output: failure.output,
      signal: failure.signal,
      now,
    });
    if (Number.isFinite(failure.retryAfterMs) && failure.retryAfterMs >= 0) {
      inferred.retryAfterMs = Math.round(failure.retryAfterMs);
    }
    return inferred;
  }

  // A caller may pass a partially classified unknown failure together with
  // raw observations. Allow clear observed patterns to refine it; ambiguous
  // observations remain unknown.
  if (
    state === 'unknown' &&
    (failure.output !== undefined || failure.exitCode !== undefined || failure.signal !== undefined)
  ) {
    const refined = classifyProviderFailure({
      exitCode: failure.exitCode,
      output: failure.output,
      signal: failure.signal,
      now,
    });
    if (refined.state !== 'unknown') {
      if (Number.isFinite(failure.retryAfterMs) && failure.retryAfterMs >= 0) {
        refined.retryAfterMs = Math.round(failure.retryAfterMs);
      }
      return refined;
    }
  }

  const behavior = STATE_BEHAVIOR[state];
  const normalized = {
    state,
    retryable: typeof failure.retryable === 'boolean' ? failure.retryable : behavior.retryable,
    handoffRecommended: typeof failure.handoffRecommended === 'boolean'
      ? failure.handoffRecommended
      : behavior.handoffRecommended,
    reason: typeof failure.reason === 'string' && failure.reason.trim() ? failure.reason : behavior.reason,
  };
  if (Number.isFinite(failure.retryAfterMs) && failure.retryAfterMs >= 0) {
    normalized.retryAfterMs = Math.round(failure.retryAfterMs);
  } else if (failure.output !== undefined || failure.exitCode !== undefined || failure.signal !== undefined) {
    const parsed = classifyProviderFailure({
      state,
      exitCode: failure.exitCode,
      output: failure.output,
      signal: failure.signal,
      now,
    });
    if (parsed.retryAfterMs !== undefined) normalized.retryAfterMs = parsed.retryAfterMs;
  }
  return normalized;
}

function isLocalCandidate(candidate) {
  if (candidate.local === true || normalizeEnum(candidate.locality) === 'local') return true;
  if (candidate.local === false || ['external', 'remote'].includes(normalizeEnum(candidate.locality))) return false;
  return normalizeCostClass(candidate.costClass) === 'A';
}

function allowedCostClassSet(requested) {
  if (requested === undefined || requested === null) return new Set(ALLOWED_COST_CLASSES);
  if (!Array.isArray(requested)) throw new TypeError('policy.allowedCostClasses must be an array');
  // C-F can never be enabled here; this policy helper is deliberately $0-only.
  return new Set(requested.map(normalizeCostClass).filter((value) => COST_CLASS_LOOKUP.has(value)));
}

function scorePartsFor(quality, currentLoad, loadWeight) {
  const loadKnown = typeof currentLoad === 'number' && Number.isFinite(currentLoad) && currentLoad >= 0 && currentLoad <= 1;
  if (!loadKnown) {
    return {
      score: Math.round(quality * 1000) / 1000,
      scoreParts: { quality, loadHeadroom: null, loadWeight: null },
      flags: ['currentLoadUnknown'],
    };
  }
  const loadHeadroom = Math.round((1 - currentLoad) * 100 * 1000) / 1000;
  const score = Math.round((quality * (1 - loadWeight) + loadHeadroom * loadWeight) * 1000) / 1000;
  return {
    score,
    scoreParts: { quality, loadHeadroom, loadWeight },
    flags: [],
  };
}

function compareText(a, b) {
  const left = String(a ?? '').toLowerCase();
  const right = String(b ?? '').toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Pick the strongest eligible alternative after mandatory gates.
 *
 * Gate order is intentional: classification privacy, cost policy ($0; only
 * A/B and never C-F), eligibility, quality threshold, then availability and
 * same-provider exclusion. Unknown quality is excluded, never estimated.
 * Unknown failure states need `consecutiveFailures >= unknownFailureThreshold`
 * (or `circuitOpen: true`) before an immediate switch is allowed.
 */
export function evaluateFailover({ failure, candidates = [], policy = {} } = {}) {
  if (!Array.isArray(candidates)) throw new TypeError('candidates must be an array');
  const now = Number.isFinite(policy.now) ? policy.now : undefined;
  const classified = normalizeFailureForPolicy(failure, now);
  const failureProvider = typeof failure?.provider === 'string' ? failure.provider.trim() : '';

  const unknownFailureThreshold = requirePositiveInteger(
    policy.unknownFailureThreshold ?? DEFAULT_FAILURE_THRESHOLD,
    'policy.unknownFailureThreshold',
  );
  const unknownFailureCount = classified.state === 'unknown'
    ? requireNonNegativeInteger(
        failure?.consecutiveFailures ?? failure?.failures ?? failure?.failureCount ?? 0,
        'failure.consecutiveFailures',
      )
    : 0;

  let needsFailover;
  if (classified.state === 'available') {
    needsFailover = false;
  } else if (classified.state === 'unknown') {
    needsFailover = failure?.circuitOpen === true || unknownFailureCount >= unknownFailureThreshold;
  } else {
    needsFailover = true;
  }

  const retryAfterFields = classified.retryAfterMs !== undefined
    ? { retryAfterMs: classified.retryAfterMs }
    : {};

  if (!needsFailover) {
    const reason = classified.state === 'available'
      ? 'provider is available; no failover is needed'
      : `unknown failure count ${unknownFailureCount} is below threshold ${unknownFailureThreshold}; do not immediately switch on ambiguous errors; retry or recheck the original provider`;
    return {
      decision: 'retry',
      candidate: null,
      reason,
      rationale: [`provider failure state "${classified.state}": ${classified.reason}`, reason],
      rejected: [],
      ranked: [],
      preserveWork: true,
      failureState: classified.state,
      unknownFailureCount,
      unknownFailureThreshold,
      ...retryAfterFields,
    };
  }

  const classification = normalizeClassification(policy.classification);
  const localOnly = (classification != null && LOCAL_ONLY_LOOKUP.has(classification)) || policy.localOnly === true;
  const allowedCosts = allowedCostClassSet(policy.allowedCostClasses);
  const minQualityRaw = policy.minQuality ?? policy.minBenchmark ?? 0;
  const minQuality = requireFiniteNumber(minQualityRaw, 'policy.minQuality');
  if (minQuality < 0 || minQuality > 100) {
    throw new RangeError('policy.minQuality must be between 0 and 100');
  }
  const loadWeightRaw = policy.loadWeight ?? DEFAULT_LOAD_WEIGHT;
  const loadWeight = requireFiniteNumber(loadWeightRaw, 'policy.loadWeight');
  if (loadWeight < 0 || loadWeight > 1) {
    throw new RangeError('policy.loadWeight must be between 0 and 1');
  }

  const rejected = [];
  const scored = [];

  candidates.forEach((candidate, index) => {
    const entry = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? candidate : {};
    const reasons = [];
    const provider = typeof entry.provider === 'string' ? entry.provider.trim() : '';
    const model = typeof entry.model === 'string' ? entry.model.trim() : '';
    if (!provider) reasons.push('provider is missing');
    if (!model) reasons.push('model is missing');

    const costClass = normalizeCostClass(entry.costClass);
    if (classification == null) {
      reasons.push('classification is missing or unrecognized; privacy gate fails closed');
    } else if (localOnly && !isLocalCandidate(entry)) {
      reasons.push(`classification "${classification}" and policy require local-only capacity under the privacy gate`);
    }
    if (costClass === 'C' || costClass === 'D' || costClass === 'E' || costClass === 'F') {
      reasons.push(`cost class ${costClass} is blocked by the $0 policy (only A/B permitted; C-F disabled)`);
    } else if (!COST_CLASS_LOOKUP.has(costClass)) {
      reasons.push(`cost class "${costClass || 'unknown'}" is not allowed (only A/B permitted)`);
    } else if (!allowedCosts.has(costClass)) {
      reasons.push(`cost class ${costClass} is disabled by the narrowed policy`);
    }
    if (entry.eligible !== true) {
      reasons.push('eligibility is not verified (eligible must be true)');
    }

    const qualityRaw = entry.quality ?? entry.benchmarkScore;
    const quality = typeof qualityRaw === 'number' && Number.isFinite(qualityRaw) ? qualityRaw : null;
    if (quality == null) {
      reasons.push('quality is unknown; excluded rather than estimated');
    } else if (quality < 0 || quality > 100) {
      reasons.push('quality is invalid (expected a measured number from 0 to 100)');
    } else if (quality < minQuality) {
      reasons.push(`quality ${quality} is below threshold ${minQuality}`);
    }

    const health = normalizeState(entry.health);
    if (health !== 'available') {
      reasons.push(`health is "${health ?? 'unknown'}" (must be available)`);
    }
    if (failureProvider && provider && provider.toLowerCase() === failureProvider.toLowerCase()) {
      reasons.push(`same provider "${provider}" as the failed primary is excluded (no account rotation or same-provider retry in failover)`);
    }

    if (reasons.length) {
      rejected.push({ index, provider: provider || null, model: model || null, reasons });
      return;
    }

    const { score, scoreParts, flags } = scorePartsFor(quality, entry.currentLoad, loadWeight);
    scored.push({
      ...entry,
      provider,
      model,
      costClass,
      quality,
      score,
      scoreParts,
      flags,
    });
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.quality !== a.quality) return b.quality - a.quality;
    const loadA = Number.isFinite(a.currentLoad) && a.currentLoad >= 0 && a.currentLoad <= 1 ? a.currentLoad : Infinity;
    const loadB = Number.isFinite(b.currentLoad) && b.currentLoad >= 0 && b.currentLoad <= 1 ? b.currentLoad : Infinity;
    if (loadA !== loadB) return loadA - loadB;
    return compareText(a.provider, b.provider) || compareText(a.model, b.model);
  });

  const baseRationale = [
    `provider failure state "${classified.state}": ${classified.reason}`,
  ];
  if (classified.state === 'unknown') {
    baseRationale.push(`unknown failure count ${unknownFailureCount} reached threshold ${unknownFailureThreshold}${failure?.circuitOpen === true ? ' or circuit is open' : ''}`);
  }

  if (!scored.length) {
    const reason = candidates.length
      ? `no eligible alternative passed the mandatory privacy, cost, eligibility, quality, and availability gates (${rejected.length} rejected); work is preserved and waits for retry or authorized capacity`
      : 'no alternative candidates were supplied; work is preserved and waits for retry or authorized capacity';
    return {
      decision: 'waiting',
      candidate: null,
      reason,
      rationale: [...baseRationale, reason],
      rejected,
      ranked: [],
      preserveWork: true,
      failureState: classified.state,
      unknownFailureCount,
      unknownFailureThreshold,
      ...retryAfterFields,
    };
  }

  const selected = scored[0];
  const selectedBy = selected.flags.includes('currentLoadUnknown')
    ? `quality ${selected.quality}; currentLoad unknown, so the load term was excluded rather than estimated`
    : `quality ${selected.quality} and load headroom ${selected.scoreParts.loadHeadroom} at loadWeight ${loadWeight}`;
  const rationale = [
    ...baseRationale,
    `mandatory gates passed for ${scored.length} of ${candidates.length} candidate(s); ${rejected.length} rejected`,
    `selected ${selected.provider}/${selected.model} with score ${selected.score} (${selectedBy})`,
  ];
  return {
    decision: 'failover',
    candidate: selected,
    score: selected.score,
    scoreParts: selected.scoreParts,
    reason: `selected alternative ${selected.provider}/${selected.model} with score ${selected.score}; verify checkpoint handoff before dispatch`,
    rationale,
    rejected,
    ranked: scored,
    preserveWork: true,
    failureState: classified.state,
    unknownFailureCount,
    unknownFailureThreshold,
    ...retryAfterFields,
  };
}

/**
 * Return one recovery-probe schedule value for the original provider. It does
 * not sleep, schedule timers, dispatch work, or rotate accounts. The caller
 * persists and executes the probe, revalidating eligibility first.
 *
 * Delay is max(policy.cooldownMs, explicit retryAfterMs). An available
 * provider needs no probe. `now` is required epoch milliseconds so the return
 * value is deterministic and no clock is read.
 */
export function recoveryProbe({ failure, policy = {}, now } = {}) {
  const nowMs = requireFiniteNumber(now, 'now');
  const cooldownMs = requireNonNegativeNumber(policy.cooldownMs ?? DEFAULT_COOLDOWN_MS, 'policy.cooldownMs');
  const failureProvider = typeof failure?.provider === 'string' && failure.provider.trim()
    ? failure.provider.trim()
    : null;
  const policyProvider = typeof policy.provider === 'string' && policy.provider.trim()
    ? policy.provider.trim()
    : null;
  const provider = failureProvider ?? policyProvider;
  const classified = normalizeFailureForPolicy(failure, nowMs);

  if (classified.state === 'available') {
    return {
      action: 'none',
      probe: false,
      provider,
      state: 'available',
      cooldownMs,
      dueAt: null,
      delayMs: null,
      reason: 'provider is available; no recovery probe is required',
    };
  }

  const explicit = Number.isFinite(classified.retryAfterMs) ? classified.retryAfterMs : null;
  const delayMs = Math.max(cooldownMs, explicit ?? 0);
  const explicitGoverns = explicit != null && explicit > cooldownMs;
  return {
    action: 'probe',
    probe: true,
    provider,
    state: classified.state,
    cooldownMs,
    dueAt: nowMs + delayMs,
    delayMs,
    ...(explicit != null ? { retryAfterMs: explicit } : {}),
    reason: explicitGoverns
      ? 'explicit provider Retry-After/reset delay exceeds the cooldown; recheck the original provider no earlier than that time'
      : 'recheck the original provider after the documented cooldown; revalidate eligibility before dispatching work',
  };
}

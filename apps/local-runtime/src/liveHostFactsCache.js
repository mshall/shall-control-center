// V7.1 P0-07 / SW-391 — TTL-safe live host facts cache (pure, dependency-injected).
//
// SW-373 finding F1 (HIGH): app.js samples real host facts once at app boot
// inside an IIFE and stores the plain object as `v7LiveHostFacts`. Because it
// is an object, v7Runtime.resolveFacts() returns it forever; the TTL in
// createHostResourceFacts() never applies and readiness stamps the boot values
// with observedAt=now / ageMs=0 / stale=false.
//
// This module is the replacement collector. It is PURE: no node: imports, no
// ambient wall clock, no timers, no process/fs access. The caller injects:
//   - probe(): performs the actual sampling. Sync or async. Returns either
//     a flat facts object that carries its own sampledAt/observedAt (like
//     probeHostResourceFacts() / sampleResources()), or an envelope
//     { facts, observedAt | sampledAt }.
//   - now(): the clock, epoch ms or Date.
//   - ttlMs: freshness window (bounded: default 5000, min 100, max 60000).
//
// Semantics:
//   - no sample          -> probe -> fresh snapshot with the probe's REAL
//                           observedAt; ageMs = read clock - observedAt.
//   - age < ttlMs        -> return the cached sample with its ORIGINAL
//                           observedAt and the truthful ageMs; no probe.
//   - age >= ttlMs       -> probe again; success updates observedAt; failure
//                           keeps the last sample and marks the snapshot
//                           stale (or unknown when there was never a sample).
//   - probe throws, returns nothing usable, or reports a future observedAt
//                           -> never fresh; the last observedAt is preserved
//                           and the error is surfaced.
//   - concurrent expired reads while an async probe is in flight all share
//                           ONE probe promise (single-flight).
//
// read() mirrors the probe's synchronicity: a sync probe returns a snapshot
// object; an async (thenable) probe returns a Promise<snapshot>.

export const LIVE_HOST_FACTS_DEFAULT_TTL_MS = 5000;
export const LIVE_HOST_FACTS_MIN_TTL_MS = 100;
export const LIVE_HOST_FACTS_MAX_TTL_MS = 60_000;

export const LIVE_HOST_FACTS_STATUS = Object.freeze({
  FRESH: 'fresh',
  STALE: 'stale',
  UNKNOWN: 'unknown',
});

const FRESH = LIVE_HOST_FACTS_STATUS.FRESH;
const STALE = LIVE_HOST_FACTS_STATUS.STALE;
const UNKNOWN = LIVE_HOST_FACTS_STATUS.UNKNOWN;

const MAX_ERROR_LENGTH = 500;

// Probe metadata is not a host fact: never copied into snapshot.facts.
const PROBE_META_KEYS = new Set([
  'facts', 'observedAt', 'sampledAt', 'limitations', 'error', 'ok', 'platform',
]);

const EMPTY_FACTS = Object.freeze({});
const EMPTY_LIMITATIONS = Object.freeze([]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(text, max = MAX_ERROR_LENGTH) {
  const value = String(text);
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function describeError(error) {
  if (error === null || error === undefined) return 'unknown error';
  if (typeof error === 'string') return clip(error) || 'unknown error';
  if (typeof error === 'object') {
    const name = typeof error.name === 'string' && error.name ? error.name : 'Error';
    const message = typeof error.message === 'string' ? error.message : '';
    if (message) return clip(`${name}: ${message}`);
    if (typeof error.code === 'string' || typeof error.code === 'number') return clip(`${name}: ${error.code}`);
  }
  return clip(String(error)) || 'unknown error';
}

/**
 * Convert a probe-reported sample timestamp to epoch milliseconds.
 * Accepts finite epoch ms, a Date, or a Date.parse-able string (the host
 * probes emit toISOString() values). Returns null for anything else.
 */
function toEpochMs(value) {
  let ms;
  if (typeof value === 'number') ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  else return null;
  if (!Number.isFinite(ms)) return null;
  if (!Number.isFinite(new Date(ms).getTime())) return null;
  return ms;
}

/**
 * Bound a TTL to a safe range. Invalid values (missing, non-number, NaN,
 * Infinity, zero, negative) fall back to the default; valid numbers are
 * floored to an integer and clamped to [MIN_TTL_MS, MAX_TTL_MS]. A TTL of 0
 * does NOT disable caching.
 */
export function normalizeLiveHostFactsTtlMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return LIVE_HOST_FACTS_DEFAULT_TTL_MS;
  }
  return Math.min(
    LIVE_HOST_FACTS_MAX_TTL_MS,
    Math.max(LIVE_HOST_FACTS_MIN_TTL_MS, Math.floor(value)),
  );
}

function copyValue(value) {
  if (Array.isArray(value)) return value.map(copyValue);
  if (isRecord(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = copyValue(item);
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

function failureDetail(value) {
  if (typeof value.error === 'string' && value.error.trim()) return clip(value.error.trim(), 200);
  if (Array.isArray(value.limitations)) {
    const messages = value.limitations.filter((item) => typeof item === 'string' && item.trim());
    if (messages.length) return clip(messages.join('; '), 300);
  }
  return 'no reason supplied';
}

function buildSnapshot({
  status, facts = EMPTY_FACTS, observedAtMs = null, ageMs = null,
  error = null, source = 'none', limitations = EMPTY_LIMITATIONS,
}) {
  const observedAt = observedAtMs === null ? null : new Date(observedAtMs).toISOString();
  return Object.freeze({
    status,
    fresh: status === FRESH,
    stale: status === STALE,
    facts,
    observedAt,
    observedAtMs,
    ageMs,
    error,
    source,
    limitations,
  });
}

/**
 * Create a TTL-safe live host facts collector.
 *
 * @param {object} options
 * @param {Function} options.probe  required: sync/async sampler (see header)
 * @param {Function} options.now    required: injected clock, () => epoch ms | Date
 * @param {number} [options.ttlMs]  freshness window; bounded by normalizeLiveHostFactsTtlMs
 * @returns {{read: Function, peek: Function, ttlMs: number, probeCount: number}}
 *   - read(): returns a frozen snapshot; Promise<snapshot> if probe was async.
 *   - peek(): snapshot from the current cache without ever calling probe.
 *   - ttlMs: the bounded TTL actually in force.
 *   - probeCount: number of probe invocations (successes and failures).
 */
export function createLiveHostFactsCache(options = {}) {
  const opts = isRecord(options) ? options : {};
  if (typeof opts.probe !== 'function') {
    throw new TypeError('createLiveHostFactsCache requires a probe() function');
  }
  if (typeof opts.now !== 'function') {
    throw new TypeError('createLiveHostFactsCache requires a now() clock function (no ambient clock fallback)');
  }
  const probe = opts.probe;
  const now = opts.now;
  const ttlMs = normalizeLiveHostFactsTtlMs(opts.ttlMs);

  let cache = null; // { facts: frozen object, observedAtMs: number }
  let inFlight = null; // Promise<snapshot> from an async probe
  let lastLimitations = EMPTY_LIMITATIONS;
  let probeCount = 0;

  function observeClock() {
    try {
      const raw = now();
      let ms = null;
      if (typeof raw === 'number') ms = raw;
      else if (raw instanceof Date) ms = raw.getTime();
      if (ms === null || !Number.isFinite(ms) || !Number.isFinite(new Date(ms).getTime())) {
        return { ok: false, error: 'host facts clock returned an invalid timestamp' };
      }
      return { ok: true, ms };
    } catch (error) {
      return { ok: false, error: `host facts clock unavailable (${describeError(error)})` };
    }
  }

  function freshSnapshot(ageMs, source) {
    return buildSnapshot({
      status: FRESH,
      facts: cache.facts,
      observedAtMs: cache.observedAtMs,
      ageMs,
      error: null,
      source,
      limitations: lastLimitations,
    });
  }

  function staleSnapshot(nowMs, error) {
    let ageMs = null;
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      const age = nowMs - cache.observedAtMs;
      if (age >= 0) ageMs = age;
    }
    return buildSnapshot({
      status: STALE,
      facts: cache.facts,
      observedAtMs: cache.observedAtMs,
      ageMs,
      error,
      source: 'cache',
      limitations: lastLimitations,
    });
  }

  function unknownSnapshot(error) {
    return buildSnapshot({
      status: UNKNOWN,
      facts: EMPTY_FACTS,
      observedAtMs: null,
      ageMs: null,
      error,
      source: 'none',
      limitations: EMPTY_LIMITATIONS,
    });
  }

  /** Keep the last sample on failure; never mint a fresh observedAt. */
  function failedSnapshot(nowMs, error) {
    if (cache !== null) return staleSnapshot(nowMs, error);
    return unknownSnapshot(error);
  }

  /** Clock unreadable: age is unknowable, so the cache can never be fresh. */
  function clockFailureSnapshot(error) {
    if (cache !== null) return staleSnapshot(null, error);
    return unknownSnapshot(error);
  }

  function interpretProbeResult(value, sampleStartMs, clockAfterMs) {
    if (!isRecord(value)) {
      return { ok: false, error: 'probe returned no usable host facts' };
    }
    if (value.ok === false) {
      return { ok: false, error: `probe reported failure (${failureDetail(value)})` };
    }

    let factsSource = value;
    if (Object.prototype.hasOwnProperty.call(value, 'facts')) {
      if (!isRecord(value.facts)) {
        return { ok: false, error: 'probe returned an invalid facts object' };
      }
      factsSource = value.facts;
    }

    const observedRaw = value.observedAt !== undefined ? value.observedAt
      : value.sampledAt !== undefined ? value.sampledAt
        : factsSource.observedAt !== undefined ? factsSource.observedAt
          : factsSource.sampledAt;

    let observedAtMs;
    if (observedRaw === undefined) {
      observedAtMs = sampleStartMs;
    } else {
      observedAtMs = toEpochMs(observedRaw);
      if (observedAtMs === null) {
        return { ok: false, error: 'probe returned an invalid observedAt timestamp' };
      }
    }
    if (observedAtMs > clockAfterMs) {
      return { ok: false, error: 'probe reported observedAt in the future; sample rejected' };
    }

    const facts = {};
    for (const [key, item] of Object.entries(factsSource)) {
      if (PROBE_META_KEYS.has(key) || item === undefined) continue;
      facts[key] = copyValue(item);
    }
    const hasConfirmedFact = Object.values(facts).some((item) => item !== null && item !== undefined);
    if (!hasConfirmedFact) {
      const limitations = Array.isArray(value.limitations) ? value.limitations : [];
      const detail = limitations.filter((item) => typeof item === 'string').join('; ');
      return {
        ok: false,
        error: `probe returned no host facts${detail ? ` (${clip(detail, 300)})` : ''}`,
      };
    }

    const limitationsSource = Array.isArray(value.limitations) ? value.limitations
      : Array.isArray(factsSource.limitations) ? factsSource.limitations : [];
    const limitations = Object.freeze(
      limitationsSource.filter((item) => typeof item === 'string' && item.trim()),
    );
    return { ok: true, facts: deepFreeze(facts), observedAtMs, limitations };
  }

  function settleSuccess(parsed, clockAfterMs) {
    cache = { facts: parsed.facts, observedAtMs: parsed.observedAtMs };
    lastLimitations = parsed.limitations;
    const ageMs = clockAfterMs - parsed.observedAtMs;
    const fresh = ageMs < ttlMs;
    return buildSnapshot({
      status: fresh ? FRESH : STALE,
      facts: parsed.facts,
      observedAtMs: parsed.observedAtMs,
      ageMs: ageMs >= 0 ? ageMs : null,
      error: fresh ? null : `probe returned a sample ${ageMs} ms old, beyond ttlMs=${ttlMs}`,
      source: 'probe',
      limitations: parsed.limitations,
    });
  }

  function settleSyncProbe(value, sampleStartMs) {
    const after = observeClock();
    if (!after.ok) return clockFailureSnapshot(after.error);
    const parsed = interpretProbeResult(value, sampleStartMs, after.ms);
    if (!parsed.ok) return failedSnapshot(after.ms, parsed.error);
    return settleSuccess(parsed, after.ms);
  }

  function startAsyncProbe(thenable, sampleStartMs) {
    const pending = Promise.resolve(thenable).then(
      (value) => {
        try {
          const after = observeClock();
          if (!after.ok) return clockFailureSnapshot(after.error);
          const parsed = interpretProbeResult(value, sampleStartMs, after.ms);
          if (!parsed.ok) return failedSnapshot(after.ms, parsed.error);
          return settleSuccess(parsed, after.ms);
        } catch (error) {
          return failedSnapshot(null, `host facts probe result could not be read (${describeError(error)})`);
        }
      },
      (error) => {
        let nowMs = null;
        try {
          const after = observeClock();
          if (after.ok) nowMs = after.ms;
        } catch { /* clock failure is reported through the probe error below */ }
        return failedSnapshot(nowMs, `host facts probe failed (${describeError(error)})`);
      },
    );
    let settled;
    settled = pending.finally(() => {
      if (inFlight === settled) inFlight = null;
    });
    inFlight = settled;
    return settled;
  }

  /**
   * Return the current host facts snapshot. Runs the probe only when there is
   * no sample or the cached sample is at/after the TTL boundary. Never throws:
   * probe/clock failures become stale/unknown snapshots with an error.
   */
  function read() {
    if (inFlight !== null) return inFlight;

    const before = observeClock();
    if (!before.ok) return clockFailureSnapshot(before.error);

    if (cache !== null) {
      const ageMs = before.ms - cache.observedAtMs;
      if (ageMs >= 0 && ageMs < ttlMs) return freshSnapshot(ageMs, 'cache');
    }

    probeCount += 1;
    let value;
    try {
      value = probe();
    } catch (error) {
      return failedSnapshot(before.ms, `host facts probe failed (${describeError(error)})`);
    }
    if (value !== null && (typeof value === 'object' || typeof value === 'function')
        && typeof value.then === 'function') {
      return startAsyncProbe(value, before.ms);
    }
    return settleSyncProbe(value, before.ms);
  }

  /**
   * Inspect the cache without probing. Returns a snapshot whose status reflects
   * the truthful age at this instant; a stale peek keeps the original sample.
   */
  function peek() {
    const clock = observeClock();
    if (!clock.ok) return clockFailureSnapshot(clock.error);
    if (cache === null) return unknownSnapshot(null);
    const ageMs = clock.ms - cache.observedAtMs;
    if (ageMs >= 0 && ageMs < ttlMs) return freshSnapshot(ageMs, 'cache');
    return staleSnapshot(clock.ms, ageMs < 0
      ? 'host facts clock moved backwards behind the sample time'
      : null);
  }

  return Object.freeze({
    read,
    peek,
    ttlMs,
    get probeCount() { return probeCount; },
  });
}

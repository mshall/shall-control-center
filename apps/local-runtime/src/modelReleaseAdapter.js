// V6.4 §O02 — idle Ollama model release consumer (local-runtime host adapter).
//
// The pure resource-profile evaluator (`packages/shall-product/src/resourceProfiles.js`)
// only *surfaces* `releaseIdleModelIds`; it never calls a model runtime. This
// adapter is the opt-in host consumer that acts on that list through the
// existing loopback Ollama runtime client:
//   - inventory: `ollamaRuntime.runningModels()` (GET /api/ps, read-only);
//   - release:   `ollamaRuntime.unloadModel(name)` (POST /api/generate with
//                keep_alive: 0 — evicts the warm model, never deletes it).
// It never calls removeModel/delete, never kills a process, never spawns a
// shell and never touches any model outside the caller-supplied release ids.
//
// Ownership ("owner: shall marker" allow-list):
//   - `allowList` / `ownedModelIds` names are Vanthor-owned from adapter creation;
//   - `markLoadedByShall(name)` (app's explicit /runtime/ollama/load route) and
//     `markModelUsed(name)` / `withModelUse(name, fn)` (app's local chat/coding
//     calls) add a name to the in-memory allow-list. A running model that is not
//     in that allow-list is reported as owner:'unknown' and is NEVER unloaded.
// The allow-list is intentionally process-local: no ownership is inferred from
// Ollama's shared running list after a restart unless the operator re-declares
// it (SHALL_MODEL_RELEASE_ALLOWLIST) or Vanthor loads/uses the model again.
//
// Every unload is re-validated immediately before the call: ownership,
// pin/busy veto, fresh running inventory, idle proof from the last observed use
// and the report's modelIdleMs threshold. Failures are recorded per id with
// exponential retry cooldown; they never throw out of `release()` and never
// stop the scheduler. The unload request is bounded by a timeout; the timeout
// stops waiting but does not kill anything.
//
// Default OFF: `enabled` must be exactly true. app.js creates the adapter only
// when BOTH SHALL_RESOURCE_PROFILE_AWARE=1 and SHALL_MODEL_RELEASE_ENABLED=1.

export const MODEL_RELEASE_DEFAULTS = Object.freeze({
  unloadTimeoutMs: 5_000,
  inventoryTimeoutMs: 2_500,
  refreshIntervalMs: 15_000,
  retryBaseMs: 30_000,
  retryMaxMs: 10 * 60_000,
  recentUnloadMs: 30_000,
});

/** Parse a comma-separated env value (or an array) into exact model names. */
export function parseModelReleaseAllowList(value) {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const out = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    const name = part.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeName(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function positiveMs(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeOrNull(value, fallback = null) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function describeError(error) {
  try {
    const raw = error && typeof error === 'object' && typeof error.message === 'string'
      ? error.message
      : String(error);
    const firstLine = raw.split(/\r?\n/, 1)[0].trim();
    return (firstLine || 'unknown error').slice(0, 240);
  } catch {
    return 'unknown error';
  }
}

async function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function cloneReleaseResult(result) {
  return {
    requestedIds: [...result.requestedIds],
    releasedIds: [...result.releasedIds],
    skipped: result.skipped.map((item) => ({ ...item })),
    errors: result.errors.map((item) => ({ ...item })),
    nextAttemptAt: result.nextAttemptAt,
    ok: result.ok,
  };
}

/**
 * Create the idle-model release adapter.
 *
 * @param {object} [options]
 * @param {boolean} [options.enabled] explicit opt-in; anything else = no-op adapter
 * @param {object} [options.runtime] Ollama runtime client (runningModels, unloadModel)
 * @param {object} [options.ollamaRuntime] alias for runtime
 * @param {string|string[]} [options.allowList] exact Vanthor-owned model ids
 * @param {string[]} [options.pinnedModelIds] ids that must never be released
 * @param {Function} [options.isPinned] extra pin veto `(name) => boolean`; throw => pinned
 * @param {number} [options.idleMs] fallback idle threshold when report has none
 * @param {Function} [options.clock] injectable clock () => epochMs | Date | ISO
 * @param {Function} [options.now] alias for clock
 * @param {number} [options.unloadTimeoutMs]
 * @param {number} [options.inventoryTimeoutMs]
 * @param {number} [options.refreshIntervalMs] 0 disables the background refresh timer
 * @param {number} [options.retryBaseMs] first failure cooldown
 * @param {number} [options.retryMaxMs] cooldown cap (exponential backoff)
 * @param {number} [options.recentUnloadMs] no-repeat guard after a successful unload
 */
export function createModelReleaseAdapter(options = {}) {
  const opts = isRecord(options) ? options : {};
  const enabled = opts.enabled === true;
  const runtime = opts.runtime ?? opts.ollamaRuntime ?? null;
  const timeoutMs = positiveMs(opts.unloadTimeoutMs ?? opts.timeoutMs, MODEL_RELEASE_DEFAULTS.unloadTimeoutMs);
  const inventoryTimeoutMs = positiveMs(opts.inventoryTimeoutMs, MODEL_RELEASE_DEFAULTS.inventoryTimeoutMs);
  const refreshIntervalMs = nonNegativeOrNull(
    opts.refreshIntervalMs,
    MODEL_RELEASE_DEFAULTS.refreshIntervalMs,
  );
  const configuredRetryBase = positiveMs(opts.retryBaseMs, MODEL_RELEASE_DEFAULTS.retryBaseMs);
  const retryMaxMs = Math.max(
    configuredRetryBase,
    positiveMs(opts.retryMaxMs, MODEL_RELEASE_DEFAULTS.retryMaxMs),
  );
  const recentUnloadMs = nonNegativeOrNull(
    opts.recentUnloadMs ?? opts.successCooldownMs,
    MODEL_RELEASE_DEFAULTS.recentUnloadMs,
  );
  const fallbackIdleMs = nonNegativeOrNull(opts.idleMs, null);
  const clock = typeof opts.clock === 'function'
    ? opts.clock
    : typeof opts.now === 'function' ? opts.now : () => Date.now();
  const isPinnedHook = typeof opts.isPinned === 'function' ? opts.isPinned : null;
  const pinnedIds = new Set(parseModelReleaseAllowList(opts.pinnedModelIds));

  // name -> { lastUsedAt, inFlight, confirmed }
  // `confirmed` is the owner:'shall' marker. A search/chat attempt only becomes
  // confirmed after the model call succeeds (or after an explicit load/use).
  const owned = new Map();
  // name -> { name, expiresAt: string|null, bytes: number|null } — last successful inventory
  const running = new Map();
  const attempts = new Map();
  const nextAttemptAt = new Map();
  const recentUnloaded = new Map();
  let refreshTimer = null;
  let refreshPromise = null;
  let releaseInFlight = false;
  let closed = false;
  let lastRefreshAt = null;
  let lastRefreshError = null;
  let lastRelease = null;

  function nowMs(explicit) {
    const explicitMs = toMs(explicit);
    if (explicitMs !== null) return explicitMs;
    try {
      const ms = toMs(clock());
      if (ms !== null) return ms;
    } catch { /* fall through */ }
    return Date.now();
  }

  function ensureOwnedEntry(name) {
    let entry = owned.get(name);
    if (!entry) {
      entry = { lastUsedAt: null, inFlight: 0, confirmed: false };
      owned.set(name, entry);
    }
    return entry;
  }

  function confirmedEntry(name) {
    const entry = owned.get(name);
    return entry && entry.confirmed === true ? entry : null;
  }

  function resetReleaseState(name) {
    attempts.delete(name);
    nextAttemptAt.delete(name);
    recentUnloaded.delete(name);
  }

  function retryUntil(name) {
    let until = null;
    for (const value of [nextAttemptAt.get(name), recentUnloaded.get(name)]) {
      if (typeof value === 'number' && Number.isFinite(value) && (until === null || value > until)) until = value;
    }
    return until;
  }

  function recordFailure(name, now) {
    const count = (attempts.get(name) ?? 0) + 1;
    attempts.set(name, count);
    const exponent = Math.min(count - 1, 20);
    const delay = Math.min(retryMaxMs, configuredRetryBase * (2 ** exponent));
    nextAttemptAt.set(name, now + delay);
    return delay;
  }

  function pinnedNow(name) {
    if (pinnedIds.has(name)) return true;
    const entry = owned.get(name);
    if (entry?.pinned === true) return true;
    if (isPinnedHook) {
      try {
        if (isPinnedHook(name) === true) return true;
      } catch {
        return true; // fail safe: a broken veto means pinned
      }
    }
    return false;
  }

  function idleThresholdFromReport(report) {
    const candidates = [
      report?.modelRuntime?.modelIdleMs,
      report?.integration?.modelRuntime?.modelIdleMs,
      report?.limits?.modelIdleMs,
      fallbackIdleMs,
    ];
    for (const value of candidates) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    }
    return null;
  }

  /** Add/refresh a Vanthor-owned model marker. `at` may be an epoch ms/Date/ISO. */
  function markModelUsed(name, at) {
    if (!enabled) return false;
    const id = normalizeName(name);
    if (!id) return false;
    const entry = ensureOwnedEntry(id);
    const atMs = toMs(at);
    entry.confirmed = true;
    entry.lastUsedAt = atMs === null ? nowMs() : atMs;
    resetReleaseState(id);
    return true;
  }

  /** Explicit successful load through Vanthor's Ollama runtime route. */
  function markLoadedByShall(name, at) {
    return markModelUsed(name, at);
  }

  /**
   * Mark a model as currently used by Vanthor: owner:'shall', busy until the
   * work promise settles, lastUsedAt refreshed at start and end. Bookkeeping
   * never masks the work function's own result or error.
   */
  async function withModelUse(name, work) {
    if (typeof work !== 'function') throw new TypeError('withModelUse requires a function');
    const id = normalizeName(name);
    if (!enabled || !id) return work();
    let entry = null;
    try {
      entry = ensureOwnedEntry(id);
      entry.inFlight += 1;
      if (entry.confirmed) entry.lastUsedAt = nowMs();
      resetReleaseState(id);
    } catch { entry = null; }
    let succeeded = false;
    try {
      const out = await work();
      succeeded = true;
      return out;
    } finally {
      if (entry) {
        try {
          entry.inFlight = Math.max(0, entry.inFlight - 1);
          if (succeeded) entry.confirmed = true;
          if (entry.confirmed) entry.lastUsedAt = nowMs();
        } catch { /* bookkeeping must not mask the model result */ }
      }
    }
  }

  /** Note a manual unload/remove (route) so a stale cache cannot be released again. */
  function markUnloaded(name) {
    const id = normalizeName(name);
    if (!id) return false;
    running.delete(id);
    resetReleaseState(id);
    return true;
  }

  /**
   * Read-only loadedModels snapshot for the resource-profile evaluator.
   * Only the allow-listed (Vanthor-owned) entries carry owner:'shall'. Everything
   * else currently running is owner:'unknown' and therefore never releasable.
   */
  function loadedModelsFacts() {
    if (!enabled) return [];
    const out = [];
    for (const [id, info] of running) {
      const entry = confirmedEntry(id);
      const fact = {
        id,
        owner: entry ? 'shall' : 'unknown',
        pinned: pinnedNow(id),
        busy: entry ? entry.inFlight > 0 : false,
      };
      if (entry && entry.lastUsedAt !== null) fact.lastUsedAt = new Date(entry.lastUsedAt).toISOString();
      if (typeof info.bytes === 'number' && Number.isFinite(info.bytes) && info.bytes >= 0) fact.bytes = info.bytes;
      out.push(fact);
    }
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return out;
  }

  /** Read-only Ollama /api/ps refresh (bounded) with best-effort activity hints. */
  async function refresh() {
    if (!enabled) return { ok: false, error: 'disabled' };
    if (closed) return { ok: false, error: 'closed' };
    if (!runtime || typeof runtime.runningModels !== 'function') {
      lastRefreshError = 'model runtime runningModels() is not available';
      return { ok: false, error: lastRefreshError };
    }
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      try {
        const raw = await withTimeout(
          Promise.resolve().then(() => runtime.runningModels()),
          inventoryTimeoutMs,
          'model inventory timed out',
        );
        if (!Array.isArray(raw)) throw new Error('model inventory did not return an array');
        const next = new Map();
        for (const item of raw) {
          if (!isRecord(item)) continue;
          const name = normalizeName(item.name) || normalizeName(item.id) || normalizeName(item.model);
          if (!name) continue;
          const bytes = typeof item.sizeVram === 'number' && Number.isFinite(item.sizeVram) && item.sizeVram >= 0
            ? item.sizeVram
            : typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0
              ? item.sizeBytes
              : typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes >= 0 ? item.bytes : null;
          next.set(name, {
            name,
            expiresAt: typeof item.expiresAt === 'string' && item.expiresAt ? item.expiresAt : null,
            bytes,
          });
        }
        const now = nowMs();
    for (const [name, info] of next) {
          const entry = confirmedEntry(name);
          if (!entry) continue;
          const prior = running.get(name);
          let recentActivity = false;
          if (prior) {
            if (info.expiresAt && prior.expiresAt && info.expiresAt !== prior.expiresAt) recentActivity = true;
          } else {
            // First observed appearance (or reappearance after an unload):
            // treat it as fresh activity so it must re-earn an idle window.
            recentActivity = true;
          }
          if (recentActivity) {
            entry.lastUsedAt = now;
            resetReleaseState(name);
          }
        }
        running.clear();
        for (const [name, info] of next) running.set(name, info);
        lastRefreshAt = now;
        lastRefreshError = null;
        return { ok: true, modelIds: [...next.keys()] };
      } catch (error) {
        lastRefreshError = describeError(error);
        return { ok: false, error: lastRefreshError };
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  }

  /**
   * Release only the ids the evaluator report returned, after re-validating the
   * allow-list marker, pin/busy vetoes, fresh running inventory, idle proof and
   * retry cooldown. Never throws; returns a plain ids/errors summary.
   */
  async function release(ids, report, ctx = {}) {
    const requested = [];
    if (Array.isArray(ids)) {
      for (const value of ids) {
        const id = normalizeName(value);
        if (id && !requested.includes(id)) requested.push(id);
      }
    }
    const result = { requestedIds: requested, releasedIds: [], skipped: [], errors: [], nextAttemptAt: null, ok: true };
    if (requested.length === 0) return result;
    if (!enabled) {
      result.skipped = requested.map((id) => ({ id, reason: 'disabled' }));
      return result;
    }
    if (closed) {
      result.skipped = requested.map((id) => ({ id, reason: 'closed' }));
      return result;
    }
    if (releaseInFlight) {
      result.skipped = requested.map((id) => ({ id, reason: 'in-progress' }));
      return result;
    }
    releaseInFlight = true;
    try {
      const now = nowMs(ctx?.now);
      const idleThreshold = idleThresholdFromReport(report);
      const candidates = [];
      for (const id of requested) {
        const entry = confirmedEntry(id);
        if (!entry) { result.skipped.push({ id, reason: 'unowned' }); continue; }
        if (pinnedNow(id)) { result.skipped.push({ id, reason: 'pinned' }); continue; }
        if (entry.inFlight > 0) { result.skipped.push({ id, reason: 'busy' }); continue; }
        const until = retryUntil(id);
        if (until !== null && now < until) { result.skipped.push({ id, reason: 'cooldown' }); continue; }
        candidates.push(id);
      }

      if (candidates.length > 0) {
        const refreshed = await refresh();
        if (!refreshed.ok) {
          const error = refreshed.error || 'model inventory unavailable';
          for (const id of candidates) {
            recordFailure(id, now);
            result.errors.push({ id, error });
          }
        } else {
          for (const id of candidates) {
            const entry = confirmedEntry(id);
            if (!entry) { result.skipped.push({ id, reason: 'unowned' }); continue; }
            if (pinnedNow(id)) { result.skipped.push({ id, reason: 'pinned' }); continue; }
            if (entry.inFlight > 0) { result.skipped.push({ id, reason: 'busy' }); continue; }
            if (!running.has(id)) { result.skipped.push({ id, reason: 'not-running' }); continue; }
            const until = retryUntil(id);
            if (until !== null && now < until) { result.skipped.push({ id, reason: 'cooldown' }); continue; }
            if (idleThreshold === null) { result.skipped.push({ id, reason: 'idle-unknown' }); continue; }
            if (entry.lastUsedAt === null || now - entry.lastUsedAt < idleThreshold) {
              result.skipped.push({ id, reason: 'not-idle' });
              continue;
            }
            if (!runtime || typeof runtime.unloadModel !== 'function') {
              const error = 'model runtime unloadModel() is not available';
              recordFailure(id, now);
              result.errors.push({ id, error });
              continue;
            }
            try {
              await withTimeout(
                Promise.resolve().then(() => runtime.unloadModel(id)),
                timeoutMs,
                'model unload timed out',
              );
              // unloadModel only evicts the warm model (keep_alive:0). Remove it
              // from the cache so the next report cannot select it again.
              running.delete(id);
              recentUnloaded.set(id, now + recentUnloadMs);
              attempts.delete(id);
              nextAttemptAt.delete(id);
              result.releasedIds.push(id);
            } catch (error) {
              const message = describeError(error);
              recordFailure(id, now);
              result.errors.push({ id, error: message });
            }
          }
        }
      }

      result.ok = result.errors.length === 0;
      let earliest = null;
      for (const id of requested) {
        const until = retryUntil(id);
        if (until !== null && (earliest === null || until < earliest)) earliest = until;
      }
      result.nextAttemptAt = earliest;
      lastRelease = { at: new Date(now).toISOString(), ...cloneReleaseResult(result) };
      return cloneReleaseResult(result);
    } catch (error) {
      const message = describeError(error);
      result.errors.push({ id: null, error: message });
      result.ok = false;
      lastRelease = { at: new Date(nowMs(ctx?.now)).toISOString(), ...cloneReleaseResult(result) };
      return cloneReleaseResult(result);
    } finally {
      releaseInFlight = false;
    }
  }

  /** Start the unref'd read-only inventory refresh timer and one initial refresh. */
  function start() {
    if (!enabled || closed) return adapter;
    if (refreshTimer === null && refreshIntervalMs > 0) {
      refreshTimer = setInterval(() => { void refresh(); }, refreshIntervalMs);
      refreshTimer.unref?.();
    }
    void refresh();
    return adapter;
  }

  function close() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
    closed = true;
  }

  function status() {
    const retry = {};
    for (const [id, at] of nextAttemptAt) retry[id] = at;
    return {
      enabled,
      closed,
      refreshIntervalMs,
      unloadTimeoutMs: timeoutMs,
      runningModelIds: [...running.keys()].sort(),
      ownedModelIds: [...owned.entries()].filter(([, entry]) => entry.confirmed === true).map(([id]) => id).sort(),
      busyModelIds: [...owned.entries()]
        .filter(([, entry]) => entry.confirmed === true && entry.inFlight > 0)
        .map(([id]) => id)
        .sort(),
      pinnedModelIds: [...running.keys()].filter((id) => pinnedNow(id)).sort(),
      lastRefreshAt: lastRefreshAt === null ? null : new Date(lastRefreshAt).toISOString(),
      lastRefreshError,
      releaseInFlight,
      lastRelease: lastRelease ? cloneReleaseResult(lastRelease) : null,
      nextRetryAtById: retry,
    };
  }

  // Seed the explicit Vanthor-owned allow-list. Their idle window starts when the
  // adapter is created: the host observed them as candidates at that moment.
  if (enabled) {
    const seedAt = nowMs();
    for (const name of parseModelReleaseAllowList(opts.allowList ?? opts.allowlist ?? opts.ownedModelIds ?? opts.ownedModels)) {
      const entry = ensureOwnedEntry(name);
      entry.confirmed = true;
      if (entry.lastUsedAt === null) entry.lastUsedAt = seedAt;
    }
  }

  const adapter = {
    enabled,
    unloadTimeoutMs: timeoutMs,
    refreshIntervalMs,
    start,
    close,
    refresh,
    release,
    status,
    loadedModelsFacts,
    markModelUsed,
    markLoadedByShall,
    markUnloaded,
    withModelUse,
    isOwned: (name) => confirmedEntry(normalizeName(name)) !== null,
  };
  return adapter;
}

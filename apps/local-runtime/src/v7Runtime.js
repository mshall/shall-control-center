// V7 runtime wiring — durable local adapters around the already-merged pure
// modules for C1 (budget ledger), B4 (run watchdog) and C2 (hardware
// intelligence).
//
// This module owns configuration, persistence (the existing workforce_settings
// KV table — no migration), input sanitising, real prompt-run observation and
// the hardware snapshot adapter. The pure modules are untouched and remain
// side-effect free.
//
// Hard limits of this slice:
//   - It never dispatches, kills, cancels, reassigns workers or calls a
//     provider/network. Watchdog decisions are advisory records only;
//     automatic observations always report `reassignAllowed: false` because no
//     real ownership fencing consumer exists yet.
//   - The ONLY model side effect is the explicit, default-OFF
//     `hardwareUnload` opt-in: the hardware evaluator's idle-model hint is
//     executed through an injected `unloadModel(name)` (Ollama `keep_alive:0`
//     warm-model eviction) with a bounded timeout and a pre-call re-validation
//     against fresh `loadedModels` facts. It never deletes, pulls, kills or
//     touches unmanaged/busy/pinned/loading models, and never runs while facts
//     are incomplete/fail-safe.
//   - Budget reservations are the only spend gate it offers: callers must call
//     `reserveBudget()` BEFORE dispatch and reconcile/release afterwards. The
//     scheduler is NOT changed to enforce the ledger (no claim in this slice).
//   - Hardware limits are advisory outputs (maxConcurrency / admissions); the
//     scheduler is NOT changed to enforce them.
//   - Persistence is a single KV row written synchronously through one SQLite
//     connection. That serialises concurrent callers in one process (no await
//     between ledger check and commit). Cross-process writers are not locked.
//
// V10 R05 / SW-568 additive wiring: `watchdogRecovery`
// (watchdogRecoveryWiring.js) exposes the SW-560 durable checkpoint/fence/
// idempotent-receipt seam over the same SQLite handle + injected clock.
// goalPromptWorker acquires a fenced checkpoint before dispatch and settles it
// from the real worker outcome. The existing B4 watchdog DECISIONS remain
// advisory (reassignAllowed:false); only this dispatch boundary is enforcing.

import { randomUUID } from 'node:crypto';
import {
  BudgetLedger, createBudgetLedger, BudgetLedgerError,
  BUDGET_SCOPE_ID_KEYS,
} from '../../../packages/shall-product/src/budgetLedger.js';
import {
  createWatchdogState, applyWatchdogObservation, deserializeWatchdogState,
} from '../../../packages/shall-execute/src/runWatchdog.js';
import {
  evaluateHardwareIntelligence, runHardwareIntelligenceCycle, HardwareIntelligenceError,
  HARDWARE_PROFILE_IDS,
} from '../../../packages/shall-product/src/hardwareIntelligence.js';
// V10 R05 / SW-568 — production wiring for the durable watchdog recovery seam
// (SW-560). Lazy: no table is created until a prompt actually dispatches.
import { createWatchdogRecoveryRuntime } from './watchdogRecoveryWiring.js';

export const V7_RUNTIME_STATE_KEY = 'v7.runtime.state.v1';
export const V7_RUNTIME_STATE_SCHEMA = 'shall.v7Runtime.state.v1';
export const V7_RUNTIME_STATE_VERSION = 1;
export const V7_MAX_WATCHDOG_EVENTS = 500;
// V7 E3 fix — maximum retained *inactive* watchdog run records. A run whose
// durable prompt_runs row is queued/waiting/running (or that the scheduler is
// still executing) is active and is never pruned. Terminal rows and run ids
// with no prompt_runs row are evicted oldest-lastAt first beyond this bound.
export const V7_MAX_WATCHDOG_RUNS = 200;
export const V7_PROMPT_RESERVATION_NOTE_PREFIX = 'v7:prompt:';
export const V7_PROMPT_RESERVATION_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const V7_ENFORCEMENT_STATUS_SCHEMA = 'shall.v7Enforcement.status.v1';
// V7 C2 hardware idle-release executor (explicit opt-in, default OFF).
// `cooldownMs` is both the no-repeat window after a successful unload and the
// base exponential-backoff delay after a failed one.
export const V7_HARDWARE_UNLOAD_DEFAULTS = Object.freeze({
  timeoutMs: 5_000,
  cooldownMs: 30_000,
  maxCooldownMs: 10 * 60_000,
  refreshTimeoutMs: 2_500,
  maxRecords: 100,
});
// Stable executor identity for observations derived from prompt_runs. The
// scheduler's `provider` column is only filled at completion, so using it for
// the first observation would conflict with the watchdog's provider binding.
export const V7_PROMPT_PROVIDER = 'local-runtime';

/** Fields that are identity/ownership claims, never budget/watchdog inputs. */
export const V7_IDENTITY_SPOOF_FIELDS = Object.freeze([
  'ownerId', 'ownerUserId', 'userId', 'actorId', 'tenantId', 'createdBy',
  'isOwner', 'principal', 'authContext', 'role',
]);

export const V7_HARDWARE_PROFILE_ALIASES = Object.freeze({
  eco: 'eco', balanced: 'balanced', performance: 'performance',
  battery_saver: 'eco', batterysaver: 'eco', 'battery-saver': 'eco',
});

export class V7RuntimeError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'V7RuntimeError';
    this.code = code;
    this.status = status;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Remove identity/ownership claim fields from an untrusted request body. */
export function stripV7IdentityFields(input) {
  if (!isRecord(input)) return input;
  const out = { ...input };
  for (const key of V7_IDENTITY_SPOOF_FIELDS) delete out[key];
  return out;
}

export function normalizeV7HardwareProfile(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/\s+/g, '_');
  return V7_HARDWARE_PROFILE_ALIASES[key] ?? null;
}

function toClockMs(now, label = 'v7 clock') {
  const raw = typeof now === 'function' ? now() : now;
  const ms = raw instanceof Date ? raw.getTime() : Number(raw);
  if (!Number.isFinite(ms) || ms < 0) throw new Error(`${label} must return a non-negative epoch-millisecond value`);
  return Math.floor(ms);
}

/** Parse an ISO timestamp column to epoch ms, or null. */
function parseIsoMs(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// ---------------------------------------------------------------------------
// Prompt-run observation (B4) — real progress only
// ---------------------------------------------------------------------------

/**
 * True only for durable evidence that something actually progressed. Log lines,
 * heartbeats, dispatch/setup steps, model turns and failed tool calls are NOT
 * progress; counting them would mask a stalled run.
 */
export function isPromptProgressStep(step) {
  if (!isRecord(step)) return false;
  const label = typeof step.label === 'string' ? step.label : '';
  const detail = typeof step.detail === 'string' ? step.detail : '';
  // Coding agent completed a tool step: pushStep(`Tool ${name}`, 'ok').
  if (label.startsWith('Tool ') && label.length > 5) return detail === 'ok';
  // A task-specific verification finished (any exit code — it is a milestone).
  if (label === 'Verification result') return true;
  // A provider/agent produced a completed result.
  if (label === 'Provider exited zero') return true;
  if (label === 'Verified implementation') return true;
  // A local conversational answer was delivered.
  if (label === 'Answered') return true;
  return false;
}

export function countPromptProgressTokens(steps) {
  if (!Array.isArray(steps)) return 0;
  let count = 0;
  for (const step of steps) if (isPromptProgressStep(step)) count += 1;
  return count;
}

function parseSteps(row) {
  try {
    const value = JSON.parse(row?.steps_json ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

/**
 * Derive a watchdog observation from a persisted prompt_runs row.
 * `progressTokens` is the count of real-progress steps (monotonic because
 * steps_json is append-only); `heartbeatAt` is the scheduler's durable
 * heartbeat_at (the scheduler rewrites it every heartbeatMs).
 */
export function derivePromptObservation(row, { seq, at, provider, sideEffectState, success, failure } = {}) {
  if (!isRecord(row) || typeof row.id !== 'string' || !row.id) return null;
  const steps = parseSteps(row);
  const progressTokens = countPromptProgressTokens(steps);
  const heartbeat = parseIsoMs(row.heartbeat_at) ?? parseIsoMs(row.started_at) ?? parseIsoMs(row.updated_at) ?? at;
  const observation = {
    seq,
    at,
    runId: row.id,
    provider,
    heartbeatAt: heartbeat,
    progressTokens,
    sideEffectState,
    reassignAllowed: false,
  };
  if (success === true) observation.success = true;
  if (failure && typeof failure.signature === 'string') observation.failure = failure;
  return observation;
}

/** Mode-aware, conservative side-effect state for an actively running run. */
export function sideEffectStateForMode(mode) {
  return mode === 'execute' || mode === 'autonomous' ? 'in_flight' : 'none';
}

// ---------------------------------------------------------------------------
// Hardware snapshot adapter (C2)
// ---------------------------------------------------------------------------

/**
 * Map the flat hostResourceFacts/sampleResources probe fields + scheduler jobs
 * + model residency facts onto the hardwareIntelligence snapshot contract.
 * Missing fields stay missing (the evaluator reports them unavailable and
 * fails safe); nothing is defaulted to a guessed value.
 */
export function buildHardwareSnapshot(facts, { jobs, loadedModels, host } = {}) {
  const f = isRecord(facts) ? facts : {};
  const out = {};
  if (f.cpuCount !== undefined) out.cpuCount = f.cpuCount;
  if (f.loadAverage1m !== undefined) out.loadAverage1m = f.loadAverage1m;
  if (f.totalMemoryBytes !== undefined) out.totalMemoryBytes = f.totalMemoryBytes;
  // Prefer the reclaimable/available estimate when the probe supplied it; the
  // evaluator accepts freeMemoryBytes as its free value.
  const freeMemory = Number.isFinite(f.availableMemoryBytes) ? f.availableMemoryBytes : f.freeMemoryBytes;
  if (freeMemory !== undefined) out.freeMemoryBytes = freeMemory;
  if (f.memoryPressure !== undefined) out.memoryPressure = f.memoryPressure;
  if (f.swapUsedBytes !== undefined) out.swapUsedBytes = f.swapUsedBytes;
  if (f.swapTotalBytes !== undefined) out.swapTotalBytes = f.swapTotalBytes;
  if (f.thermal !== undefined) out.thermal = f.thermal;
  if (f.diskFreeBytes !== undefined) out.diskFreeBytes = f.diskFreeBytes;
  if (f.diskTotalBytes !== undefined) out.diskTotalBytes = f.diskTotalBytes;
  if (f.diskReserveBytes !== undefined) out.diskReserveBytes = f.diskReserveBytes;
  if (f.power !== undefined) out.power = f.power;
  if (f.battery !== undefined) out.battery = f.battery;
  if (f.gpu !== undefined) out.gpu = f.gpu;
  const identity = isRecord(host) ? host : (isRecord(f.host) ? f.host : null);
  if (identity) {
    const clean = {};
    for (const key of ['model', 'cpuModel', 'os', 'architecture']) {
      if (typeof identity[key] === 'string' && identity[key]) clean[key] = identity[key];
    }
    if (Object.keys(clean).length) out.host = clean;
  }
  if (jobs !== undefined) out.activeBuilds = jobs;
  if (loadedModels !== undefined) out.loadedModels = loadedModels;
  return out;
}

/**
 * Current scheduler/build jobs for the hardware adapter: the durable
 * game_build_jobs queue (real builds) and prompt_runs claimed/queued by the
 * DurablePromptScheduler. Order is running-first then submission order so the
 * evaluator's admission queue priority is deterministic. IDs only — no prompt
 * text or other private content is copied into the snapshot.
 */
export function collectHardwareJobs(db, scheduler = null, { limit = 100 } = {}) {
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
  const jobs = [];
  try {
    const builds = db.prepare(`SELECT id, target, status FROM game_build_jobs
      WHERE status IN ('running','queued')
      ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, created_at ASC, rowid ASC LIMIT ?`).all(max);
    for (const row of builds) {
      jobs.push({
        id: row.id,
        kind: row.target === 'godot_web' ? 'engine-build' : 'build',
        state: row.status,
      });
    }
  } catch { /* table may be absent on an older partial store: jobs stay incomplete */ }
  try {
    const runs = db.prepare(`SELECT id, status FROM prompt_runs
      WHERE status IN ('running','queued')
      ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, created_at ASC, rowid ASC LIMIT ?`).all(max);
    for (const row of runs) {
      jobs.push({ id: row.id, kind: 'other', state: row.status });
    }
  } catch { /* prompt_runs exists after migrations; ignore partial stores */ }
  // `scheduler.active` is authoritative for in-process claims; if a row was
  // observed there but not in the DB snapshot, include its id as running.
  if (scheduler && scheduler.active && typeof scheduler.active.keys === 'function') {
    const known = new Set(jobs.filter((job) => job.state === 'running').map((job) => job.id));
    for (const id of scheduler.active.keys()) {
      if (typeof id === 'string' && !known.has(id)) jobs.unshift({ id, kind: 'other', state: 'running' });
    }
  }
  return jobs;
}

// ---------------------------------------------------------------------------
// C2 idle model release executor (explicit opt-in, default OFF)
// ---------------------------------------------------------------------------

function emptyHardwareUnloadState() {
  return {
    records: {},
    totals: { attempted: 0, released: 0, failed: 0, skipped: 0 },
    last: null,
  };
}

function nonNegativeIntOrZero(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function finiteMsOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function shortErrorMessage(error) {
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

/**
 * Validate persisted unload bookkeeping loaded from the KV document. Bad /
 * older shapes degrade to the empty state (never to a fabricated success).
 */
export function sanitizeHardwareUnloadState(raw) {
  const out = emptyHardwareUnloadState();
  if (!isRecord(raw)) return out;
  if (isRecord(raw.records)) {
    for (const [id, entry] of Object.entries(raw.records)) {
      if (!id || !isRecord(entry)) continue;
      out.records[id] = {
        attempts: nonNegativeIntOrZero(entry.attempts),
        totalAttempts: nonNegativeIntOrZero(entry.totalAttempts),
        lastAttemptAt: finiteMsOrNull(entry.lastAttemptAt),
        lastSuccessAt: finiteMsOrNull(entry.lastSuccessAt),
        lastSkipAt: finiteMsOrNull(entry.lastSkipAt),
        lastOutcome: typeof entry.lastOutcome === 'string' ? entry.lastOutcome.slice(0, 32) : null,
        lastError: typeof entry.lastError === 'string' ? entry.lastError.slice(0, 300) : null,
        lastSkipReason: typeof entry.lastSkipReason === 'string' ? entry.lastSkipReason.slice(0, 64) : null,
        nextAttemptAt: finiteMsOrNull(entry.nextAttemptAt),
      };
    }
  }
  if (isRecord(raw.totals)) {
    out.totals = {
      attempted: nonNegativeIntOrZero(raw.totals.attempted),
      released: nonNegativeIntOrZero(raw.totals.released),
      failed: nonNegativeIntOrZero(raw.totals.failed),
      skipped: nonNegativeIntOrZero(raw.totals.skipped),
    };
  }
  if (isRecord(raw.last)) {
    const last = {};
    for (const key of ['id', 'outcome', 'error', 'reason']) {
      if (typeof raw.last[key] === 'string') last[key] = raw.last[key].slice(0, 300);
    }
    for (const key of ['at', 'durationMs', 'nextAttemptAt']) {
      const value = finiteMsOrNull(raw.last[key]);
      if (value !== null) last[key] = value;
    }
    if (typeof raw.last.ok === 'boolean') last.ok = raw.last.ok;
    if (isRecord(raw.last.release)) {
      last.release = {
        reasonCodes: Array.isArray(raw.last.release.reasonCodes)
          ? raw.last.release.reasonCodes.filter((code) => typeof code === 'string').slice(0, 10) : [],
        idleMs: finiteMsOrNull(raw.last.release.idleMs),
        bytes: finiteMsOrNull(raw.last.release.bytes),
      };
    }
    out.last = last;
  }
  return out;
}

/**
 * Same eligibility rule as the pure evaluator's release selection, applied
 * again to the freshest loadedModels facts immediately before an unload call.
 * Returns null when releasable, otherwise a stable skip reason.
 */
export function loadedModelReleaseEligibility(model, { idleThresholdMs = null, nowMs = Date.now(), futureSkewMs = 120_000 } = {}) {
  if (!isRecord(model)) return 'missing';
  if (typeof model.id !== 'string' || !model.id.trim()) return 'invalid';
  const owner = model.owner === 'shall' ? 'shall' : model.owner === 'other' ? 'other' : 'unknown';
  const managed = typeof model.managed === 'boolean' ? model.managed : owner === 'shall';
  if (managed !== true) return 'unmanaged';
  if (model.busy === true) return 'busy';
  if (model.pinned === true) return 'pinned';
  const state = typeof model.state === 'string' && model.state.trim() ? model.state.trim().toLowerCase() : 'loaded';
  if (state !== 'loaded') return 'not-loaded';
  const idle = typeof model.idle === 'boolean' ? model.idle : null;
  let idleMs = Number.isFinite(model.idleMs) && model.idleMs >= 0 ? model.idleMs : null;
  if (idleMs === null && model.lastUsedAt !== undefined && model.lastUsedAt !== null) {
    const usedMs = typeof model.lastUsedAt === 'number' ? model.lastUsedAt : Date.parse(String(model.lastUsedAt));
    if (Number.isFinite(usedMs) && usedMs - nowMs <= futureSkewMs) idleMs = Math.max(0, nowMs - usedMs);
  }
  if (idle === false) return 'not-idle';
  if (idle === true) return null;
  if (idle === null && idleMs !== null && Number.isFinite(idleThresholdMs) && idleMs >= idleThresholdMs) return null;
  return 'idle-unknown';
}

/** Bound an awaited call; stops waiting (never kills) when the timer fires. */
function withBoundedTimeout(value, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message);
      error.code = 'v7/unload-timeout';
      reject(error);
    }, ms);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(value), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// ---------------------------------------------------------------------------
// Claim-time enforcement policy (opt-in; see docs/implementation/workstreams/
// v7-runtime-enforcement.md). The helpers below never dispatch anything: they
// only decide whether a prompt claim may proceed and, for a bounded cost
// estimate, reserve/reconcile through the existing budget ledger.
// ---------------------------------------------------------------------------

/** True only when the runtime can prove this prompt uses local, free inference. */
export function promptRunIsLocalFree(db, run) {
  if (!isRecord(run)) return false;
  try {
    if (typeof run.requested_model_id === 'string' && run.requested_model_id) {
      const model = db.prepare('SELECT source FROM models WHERE id = ?').get(run.requested_model_id);
      return Boolean(model && model.source === 'ollama');
    }
    // Conversational ('ask' and other non-execute) modes always use the local
    // Ollama chat path in this runtime (there is no metered API fallback).
    if (run.mode !== 'execute' && run.mode !== 'autonomous') return true;
    // A resumed execution may carry an explicit local capacity; trust it only
    // when the identifier really names an Ollama model.
    let capacity = null;
    try { capacity = JSON.parse(run.capacity_json || 'null'); } catch { capacity = null; }
    if (isRecord(capacity)) {
      if (capacity.type === 'local_model') return true;
      const identifiers = [capacity.modelIdentifier, capacity.identifier].filter((v) => typeof v === 'string' && v);
      for (const identifier of identifiers) {
        if (db.prepare("SELECT 1 AS present FROM models WHERE identifier = ? AND source = 'ollama'").get(identifier)) return true;
      }
    }
  } catch { /* a missing model table / malformed row is not proof of free inference */ }
  return false;
}

const V7_ESTIMATE_FIELDS = new Set([
  'pricing', 'estimatedMaxMinor', 'ceilingMinor', 'estimatedMaxTokens', 'estimatedMaxTimeMs',
  'category', 'usesPaidApi', 'unattended', 'profileId', 'billingPermissionId', 'ttlMs',
  'source', 'scope',
]);

/**
 * Validate and copy a trusted cost estimate returned by the server-side
 * estimator seam. Unknown fields are dropped (never forwarded to the ledger).
 * Returns { estimate, source, error }: an error means "no bounded estimate".
 */
export function normalizePromptCostEstimate(raw) {
  if (!isRecord(raw)) return { estimate: null, source: null, error: 'estimate must be an object' };
  const out = {};
  for (const key of V7_ESTIMATE_FIELDS) {
    if (key === 'scope' || key === 'source') continue;
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  if (out.pricing !== 'fixed' && out.pricing !== 'variable' && out.pricing !== 'unknown') {
    return { estimate: null, source: null, error: 'estimate.pricing must be fixed, variable or unknown' };
  }
  if (isRecord(raw.scope)) {
    const scope = {};
    for (const key of Object.values(BUDGET_SCOPE_ID_KEYS)) {
      if (typeof raw.scope[key] === 'string' && raw.scope[key]) scope[key] = raw.scope[key];
    }
    if (Object.keys(scope).length) out.scope = scope;
  }
  const source = typeof raw.source === 'string' && raw.source ? raw.source.slice(0, 120) : 'external-estimator';
  return { estimate: out, source, error: null };
}

/** Default conservative estimate: local inference is explicitly fixed at zero. */
export function defaultPromptCostEstimate(db, run) {
  if (!promptRunIsLocalFree(db, run)) return null;
  return {
    pricing: 'fixed', estimatedMaxMinor: 0, category: 'prompt',
    usesPaidApi: false, source: 'default:local-free',
  };
}

// ---------------------------------------------------------------------------
// Runtime factory
// ---------------------------------------------------------------------------

export function createV7Runtime({
  db,
  now = () => Date.now(),
  ownerUserId = null,
  hostFacts = null,
  jobs = null,
  scheduler = null,
  loadedModels = null,
  hardwareProfile = 'balanced',
  hardwareThresholds = null,
  watchdogPolicy = null,
  budgetTimezone = 'UTC',
  budgetCurrency = 'USD',
  budgetReservationTtlMs = undefined,
  budgetSoftWarnRatio = undefined,
  hardwareEnforcement = false,
  budgetEnforcement = false,
  watchdogAdmissionBlock = false,
  promptCostEstimator = null,
  promptCostActual = null,
  // C2 idle model release: explicit opt-in, default OFF. `unloadModel(name)`
  // must be the existing Ollama runtime client's warm-model unload (never a
  // delete/pull/kill); `refreshLoadedModels` (optional) re-reads the running
  // inventory before the call; `noteModelUnloaded` (optional) keeps a cached
  // facts source accurate after a success.
  hardwareUnload = false,
  unloadModel = null,
  refreshLoadedModels = null,
  noteModelUnloaded = null,
  hardwareUnloadTimeoutMs = V7_HARDWARE_UNLOAD_DEFAULTS.timeoutMs,
  hardwareUnloadCooldownMs = V7_HARDWARE_UNLOAD_DEFAULTS.cooldownMs,
  hardwareUnloadMaxCooldownMs = V7_HARDWARE_UNLOAD_DEFAULTS.maxCooldownMs,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new V7RuntimeError('v7/invalid-db', 'createV7Runtime requires the canonical SQLite store', 500);
  }
  const clock = () => toClockMs(now);
  // V10 R05 / SW-568 — durable checkpoint/fence/receipt wiring over the SAME
  // caller-owned SQLite handle and the SAME injected clock as the runtime.
  // Construction is table-free; tables are created on the first dispatch.
  const watchdogRecovery = createWatchdogRecoveryRuntime(db, { now: clock });
  const ownerTenantId = ownerUserId
    ? (db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerUserId)?.tenant_id ?? null)
    : null;

  // ---- load persisted state ------------------------------------------------
  let stateError = null;
  let doc = null;
  try {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY);
    if (row) {
      const parsed = JSON.parse(row.value_json);
      if (!isRecord(parsed) || parsed.schema !== V7_RUNTIME_STATE_SCHEMA) {
        stateError = 'persisted V7 runtime state has an unexpected schema';
      } else {
        doc = parsed;
      }
    }
  } catch (error) {
    stateError = `persisted V7 runtime state is unreadable: ${error?.message ?? error}`;
  }

  let ledger = null;
  let watchdogState = null;
  let watchdogEvents = [];
  let hardware = {
    profile: normalizeV7HardwareProfile(typeof hardwareProfile === 'string' ? hardwareProfile : 'balanced') ?? 'balanced',
    state: null,
    evaluatedAt: null,
    unloads: emptyHardwareUnloadState(),
  };
  // Additive enforcement state (same KV row as the ledger, so a reservation
  // and the prompt that owns it are always restored together).
  let enforcement = { promptReservations: {}, watchdogAcks: {}, watchdogEscalations: {} };

  if (!stateError) {
    try {
      ledger = doc && doc.budgetLedger
        ? BudgetLedger.restore(doc.budgetLedger, { clock })
        : createBudgetLedger({
          clock,
          timezone: budgetTimezone,
          currency: budgetCurrency,
          ...(budgetReservationTtlMs !== undefined ? { reservationTtlMs: budgetReservationTtlMs } : {}),
          ...(budgetSoftWarnRatio !== undefined ? { softWarnRatio: budgetSoftWarnRatio } : {}),
        });
    } catch (error) {
      ledger = null;
      stateError = `persisted budget ledger is invalid: ${error?.message ?? error}`;
    }
    try {
      watchdogState = doc && doc.watchdog
        ? deserializeWatchdogState(doc.watchdog)
        : createWatchdogState(watchdogPolicy ?? {});
    } catch (error) {
      watchdogState = null;
      stateError = `persisted watchdog state is invalid: ${error?.message ?? error}`;
    }
    if (!stateError && Array.isArray(doc?.watchdogEvents)) {
      watchdogEvents = doc.watchdogEvents.slice(-V7_MAX_WATCHDOG_EVENTS);
    }
    if (!stateError && isRecord(doc?.hardware)) {
      const storedProfile = normalizeV7HardwareProfile(doc.hardware.profile);
      if (storedProfile) hardware.profile = storedProfile;
      if (isRecord(doc.hardware.state)) {
        hardware.state = doc.hardware.state;
        hardware.evaluatedAt = typeof doc.hardware.evaluatedAt === 'string' ? doc.hardware.evaluatedAt : null;
      }
      hardware.unloads = sanitizeHardwareUnloadState(doc.hardware.unloads);
      // Crash recovery: a persisted awaitingUnload WITHOUT a recorded
      // successful unload means we stopped between the evaluator selection
      // and the actual call (the record is written only after the call
      // settles). Clear the flag so the evaluator may select it again (the
      // persisted nextAttemptAt cooldown still applies). A recorded success
      // keeps awaitingUnload=true until the model disappears from the facts.
      if (isRecord(hardware.state) && isRecord(hardware.state.modelLifecycle)) {
        let recovered = false;
        const lifecycle = { ...hardware.state.modelLifecycle };
        for (const [id, entry] of Object.entries(lifecycle)) {
          if (!isRecord(entry) || entry.awaitingUnload !== true) continue;
          if (hardware.unloads.records[id]?.lastOutcome !== 'released') {
            lifecycle[id] = { ...entry, awaitingUnload: false };
            recovered = true;
          }
        }
        if (recovered) hardware.state = { ...hardware.state, modelLifecycle: lifecycle };
      }
    }
    if (!stateError && isRecord(doc?.enforcement)) {
      if (isRecord(doc.enforcement.promptReservations)) enforcement.promptReservations = { ...doc.enforcement.promptReservations };
      if (isRecord(doc.enforcement.watchdogAcks)) enforcement.watchdogAcks = { ...doc.enforcement.watchdogAcks };
      if (isRecord(doc.enforcement.watchdogEscalations)) enforcement.watchdogEscalations = { ...doc.enforcement.watchdogEscalations };
    }
  }

  let lastWatchdogError = null;
  let lastHardwareError = null;
  let lastBudgetGate = null;
  let lastHardwareAdmission = null;
  const lastAuditByKey = new Map();

  const assertHealthy = () => {
    if (stateError) throw new V7RuntimeError('v7/state-unreadable', stateError, 503);
    if (!ledger || !watchdogState) throw new V7RuntimeError('v7/state-unreadable', 'V7 runtime state is unavailable', 503);
  };

  // V7 E3 fix — bounded watchdog retention. The reducer stores the complete
  // lastDecision (diagnostics + evidence, ~2.6 KB) per observed run; without a
  // cap the single v7.runtime.state.v1 KV row grew linearly with every claim
  // (0 -> 122 runs / 1,277 -> 318,623 bytes in the E3 exercise).
  //
  // Retention rule:
  //   - ACTIVE runs are never pruned: prompt_runs.status in queued/waiting/
  //     running, or the scheduler still holds an in-process entry for the id.
  //   - Other runs (terminal prompt_runs rows and synthetic run ids that have
  //     no prompt_runs row) keep the V7_MAX_WATCHDOG_RUNS most recently
  //     observed records (lastAt, then createdAt, then id).
  //   - Evicting a run also drops its watchdog admission escalation and owner
  //     acknowledgement, so those maps stay bounded alongside runs.
  //   - watchdogEvents keeps its own existing V7_MAX_WATCHDOG_EVENTS cap; the
  //     most recent decisions/events survive for incident review.
  // If the durable rows cannot be classified (missing table/read error) no
  // pruning happens: boundedness never overrides correctness.
  const WATCHDOG_ACTIVE_RUN_STATUSES = new Set(['queued', 'waiting', 'running']);
  function pruneWatchdogRuns() {
    const ids = Object.keys(watchdogState.runs);
    if (ids.length <= V7_MAX_WATCHDOG_RUNS) return 0;
    const activeIds = new Set();
    try {
      const rows = db.prepare('SELECT id, status FROM prompt_runs WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids));
      for (const row of rows) if (WATCHDOG_ACTIVE_RUN_STATUSES.has(row.status)) activeIds.add(row.id);
    } catch { return 0; }
    try {
      if (scheduler?.active && typeof scheduler.active.keys === 'function') {
        for (const id of scheduler.active.keys()) if (watchdogState.runs[id]) activeIds.add(id);
      }
    } catch { /* scheduler.active is optional advisory protection */ }
    const eligible = ids.filter((id) => !activeIds.has(id));
    if (eligible.length <= V7_MAX_WATCHDOG_RUNS) return 0;
    const lastAt = (run) => (Number.isFinite(run?.lastAt) ? run.lastAt : 0);
    const createdAt = (run) => (Number.isFinite(run?.createdAt) ? run.createdAt : 0);
    eligible.sort((a, b) => lastAt(watchdogState.runs[b]) - lastAt(watchdogState.runs[a])
      || createdAt(watchdogState.runs[b]) - createdAt(watchdogState.runs[a])
      || String(b).localeCompare(String(a)));
    const evicted = eligible.slice(V7_MAX_WATCHDOG_RUNS);
    for (const id of evicted) {
      delete watchdogState.runs[id];
      if (isRecord(enforcement.watchdogEscalations)) delete enforcement.watchdogEscalations[id];
      if (isRecord(enforcement.watchdogAcks)) delete enforcement.watchdogAcks[id];
    }
    return evicted.length;
  }

  const persist = () => {
    if (stateError) return;
    pruneWatchdogRuns();
    const savedAt = new Date(clock()).toISOString();
    const nextDoc = {
      schema: V7_RUNTIME_STATE_SCHEMA,
      version: V7_RUNTIME_STATE_VERSION,
      savedAt,
      budgetLedger: ledger ? ledger.exportState() : null,
      watchdog: watchdogState,
      watchdogEvents,
      hardware,
      enforcement,
    };
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_RUNTIME_STATE_KEY, JSON.stringify(nextDoc), savedAt);
  };

  // Write the initial/default row once so the durable seam exists from boot
  // (a no-op rewrite when the stored state is unchanged after a restart).
  if (!stateError) persist();

  // ---- budget scope validation ---------------------------------------------
  const scopeKeys = new Set(Object.values(BUDGET_SCOPE_ID_KEYS));
  const scopeError = (message) => new V7RuntimeError('v7/invalid-scope', message, 400);

  function validateBudgetScope(scope) {
    if (!isRecord(scope)) throw scopeError('scope must be an object of known scope ids');
    const entries = Object.entries(scope).filter(([, value]) => value !== undefined);
    if (entries.length === 0) throw scopeError('scope must name at least one account/workspace/project/team/provider/task/overnightSession id');
    for (const [key, value] of entries) {
      if (!scopeKeys.has(key)) throw scopeError(`unknown scope key "${key}"`);
      if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200) {
        throw scopeError(`scope.${key} must be a non-empty string (max 200 chars)`);
      }
    }
    const sameTenant = (tenantId) => !ownerTenantId || tenantId === ownerTenantId;
    const exists = (sql, id, label) => {
      let row;
      try { row = db.prepare(sql).get(id); } catch { row = null; }
      if (!row) throw scopeError(`${label} "${id}" does not exist`);
      return row;
    };
    let workspaceId = null;
    let projectId = null;
    if (scope.workspaceId !== undefined) {
      const row = exists(`SELECT w.id, o.tenant_id FROM workspaces w
        JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`, scope.workspaceId, 'workspaceId');
      if (!sameTenant(row.tenant_id)) throw scopeError(`workspaceId "${scope.workspaceId}" is outside the owner tenant`);
      workspaceId = row.id;
    }
    if (scope.projectId !== undefined) {
      const row = exists(`SELECT p.id, p.workspace_id, o.tenant_id FROM projects p
        JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id WHERE p.id = ?`, scope.projectId, 'projectId');
      if (!sameTenant(row.tenant_id)) throw scopeError(`projectId "${scope.projectId}" is outside the owner tenant`);
      if (workspaceId !== null && row.workspace_id !== workspaceId) {
        throw scopeError(`projectId "${scope.projectId}" does not belong to workspaceId "${scope.workspaceId}"`);
      }
      projectId = row.id;
    }
    if (scope.taskId !== undefined) {
      const row = exists(`SELECT i.id, i.project_id, o.tenant_id FROM work_items i
        JOIN projects p ON p.id = i.project_id
        JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id WHERE i.id = ?`, scope.taskId, 'taskId');
      if (!sameTenant(row.tenant_id)) throw scopeError(`taskId "${scope.taskId}" is outside the owner tenant`);
      if (projectId !== null && row.project_id !== projectId) {
        throw scopeError(`taskId "${scope.taskId}" does not belong to projectId "${scope.projectId}"`);
      }
    }
    if (scope.providerId !== undefined) {
      const row = exists('SELECT id, user_id FROM providers WHERE id = ?', scope.providerId, 'providerId');
      if (ownerUserId && row.user_id !== ownerUserId) throw scopeError(`providerId "${scope.providerId}" is not owned by the instance owner`);
    }
    if (scope.accountId !== undefined) {
      let account = null;
      try { account = db.prepare('SELECT id, user_id FROM shall_accounts WHERE id = ?').get(scope.accountId) ?? null; } catch { account = null; }
      if (account) {
        if (ownerUserId && account.user_id !== ownerUserId) throw scopeError(`accountId "${scope.accountId}" is not owned by the instance owner`);
      } else {
        let user = null;
        try { user = db.prepare('SELECT id, tenant_id FROM users WHERE id = ?').get(scope.accountId) ?? null; } catch { user = null; }
        if (!user) throw scopeError(`accountId "${scope.accountId}" does not exist`);
        if (ownerUserId && user.id !== ownerUserId) throw scopeError(`accountId "${scope.accountId}" is not owned by the instance owner`);
        if (!sameTenant(user.tenant_id)) throw scopeError(`accountId "${scope.accountId}" is outside the owner tenant`);
      }
    }
    // teamId and overnightSessionId have no first-class table in this store;
    // they are validated structurally (non-empty, bounded) and remain opaque.
    return scope;
  }

  // ---- budget API -----------------------------------------------------------
  const budget = {
    state(at = clock()) {
      assertHealthy();
      const snapshot = ledger.snapshot({ at });
      return {
        revision: ledger.revision,
        currency: ledger.currency,
        timezone: ledger.timezone,
        reservationTtlMs: ledger.reservationTtlMs,
        at,
        atIso: new Date(at).toISOString(),
        snapshot,
        limits: ledger.listLimits(),
        outstanding: ledger.listOutstandingReservations({ at }),
        profiles: ledger.listUnattendedProfiles(),
        billingPermissions: ledger.listBillingPermissions(),
        recentScopeSnapshots: ledger.listScopeSnapshots().slice(-20),
      };
    },
    limits() {
      assertHealthy();
      return { limits: ledger.listLimits(), currency: ledger.currency, timezone: ledger.timezone };
    },
    outstanding(at = clock()) {
      assertHealthy();
      return { outstanding: ledger.listOutstandingReservations({ at }), at };
    },
    setLimit(input) {
      assertHealthy();
      if (!isRecord(input)) throw new V7RuntimeError('v7/invalid-body', 'limit body must be a JSON object', 400);
      const sanitized = stripV7IdentityFields(input);
      if (typeof sanitized.scope === 'string' && typeof sanitized.scopeId === 'string'
          && Object.prototype.hasOwnProperty.call(BUDGET_SCOPE_ID_KEYS, sanitized.scope)) {
        validateBudgetScope({ [BUDGET_SCOPE_ID_KEYS[sanitized.scope]]: sanitized.scopeId });
      }
      const limit = ledger.setLimit(sanitized);
      persist();
      return limit;
    },
    removeLimit(id) {
      assertHealthy();
      const removed = ledger.removeLimit(id);
      if (removed) persist();
      return removed;
    },
    setUnattendedProfile(id, options) {
      assertHealthy();
      const result = ledger.setUnattendedProfile(id, stripV7IdentityFields(options ?? {}));
      persist();
      return result;
    },
    grantBillingPermission(input, grantedBy) {
      assertHealthy();
      if (!isRecord(input)) throw new V7RuntimeError('v7/invalid-body', 'billing permission body must be a JSON object', 400);
      if (input.scope !== undefined) validateBudgetScope(input.scope);
      const sanitized = stripV7IdentityFields(input);
      const result = ledger.grantBillingPermission({
        ...sanitized,
        scope: sanitized.scope,
        expiresAt: sanitized.expiresAt,
        grantedBy: typeof grantedBy === 'string' && grantedBy ? grantedBy : (ownerUserId ?? 'owner'),
      });
      persist();
      return result;
    },
    revokeBillingPermission(id) {
      assertHealthy();
      const result = ledger.revokeBillingPermission(id);
      persist();
      return result;
    },
    preflight(input) {
      assertHealthy();
      if (!isRecord(input)) throw new V7RuntimeError('v7/invalid-body', 'budget request must be a JSON object', 400);
      const sanitized = stripV7IdentityFields(input);
      validateBudgetScope(sanitized.scope);
      return ledger.check(sanitized);
    },
    reserve(input) {
      assertHealthy();
      if (!isRecord(input)) throw new V7RuntimeError('v7/invalid-body', 'budget request must be a JSON object', 400);
      const sanitized = stripV7IdentityFields(input);
      validateBudgetScope(sanitized.scope);
      const decision = ledger.reserve(sanitized);
      if (decision.allowed) persist();
      return decision;
    },
    reconcile(reservationId, actual, options = {}) {
      assertHealthy();
      const cleanActual = stripV7IdentityFields(actual);
      const cleanOptions = stripV7IdentityFields(options ?? {});
      const result = ledger.reconcile(reservationId, cleanActual, cleanOptions);
      if (result.reconciled) persist();
      return result;
    },
    release(reservationId, options = {}) {
      assertHealthy();
      const cleanOptions = stripV7IdentityFields(options ?? {});
      const result = ledger.releaseReservation(reservationId, cleanOptions);
      persist();
      return result;
    },
    quarantineExpired(options = {}) {
      assertHealthy();
      const result = ledger.quarantineExpiredReservations(options);
      if (result.quarantinedCount > 0) persist();
      return result;
    },
    resolveUnknown(usageId, resolution = {}) {
      assertHealthy();
      const result = ledger.resolveUnknown(usageId, stripV7IdentityFields(resolution ?? {}));
      persist();
      return result;
    },
    recordScopeSnapshot(options = {}) {
      assertHealthy();
      const result = ledger.recordScopeSnapshot(options);
      persist();
      return result;
    },
  };

  // ---- watchdog API ---------------------------------------------------------
  const appendEvents = (events) => {
    if (!Array.isArray(events) || events.length === 0) return;
    for (const event of events) watchdogEvents.push(event);
    if (watchdogEvents.length > V7_MAX_WATCHDOG_EVENTS) {
      watchdogEvents = watchdogEvents.slice(-V7_MAX_WATCHDOG_EVENTS);
    }
  };

  function observeWatchdog(rawObservation) {
    assertHealthy();
    if (!isRecord(rawObservation)) throw new V7RuntimeError('v7/invalid-body', 'watchdog observation must be a JSON object', 400);
    const observation = stripV7IdentityFields(rawObservation);
    try {
      const previous = watchdogState;
      const result = applyWatchdogObservation(watchdogState, observation);
      if (result.state !== previous) {
        watchdogState = result.state;
        appendEvents(result.events);
        lastWatchdogError = null;
        persist();
      }
      if (Array.isArray(result.events) && result.events.some((event) => event?.type === 'watchdog.escalated')) {
        // Durable record of the advisory escalation. The runtime never kills or
        // reassigns a worker from here; admission blocking is a separate opt-in.
        const escalatedRunId = result.decision?.runId ?? observation.runId ?? null;
        if (escalatedRunId) {
          enforcement.watchdogEscalations[escalatedRunId] = {
            seq: Number.isFinite(result.decision?.seq) ? result.decision.seq : null,
            at: clock(), condition: result.decision?.condition ?? null,
          };
          persist();
        }
        recordAuditEvent('v7.watchdog_escalated', {
          runId: result.decision?.runId ?? observation.runId ?? null,
          seq: result.decision?.seq ?? null,
          condition: result.decision?.condition ?? null,
          reason: result.decision?.reason ?? null,
          action: result.decision?.action ?? null,
          automaticAction: 'none',
          at: clock(),
        }, {
          dedupeKey: `watchdog-escalated:${result.decision?.runId ?? observation.runId ?? ''}:${result.decision?.seq ?? ''}`,
          minIntervalMs: 3_600_000,
        });
      }
      return { decision: result.decision, events: result.events };
    } catch (error) {
      lastWatchdogError = { code: error?.code ?? 'watchdog/error', message: error?.message ?? String(error), at: clock() };
      throw error;
    }
  }

  function readPromptRow(runId) {
    return db.prepare(`SELECT id, status, mode, provider, heartbeat_at, started_at, updated_at, steps_json
      FROM prompt_runs WHERE id = ?`).get(runId) ?? null;
  }

  function observePromptRun(runId) {
    assertHealthy();
    const row = readPromptRow(runId);
    if (!row) return null;
    const existing = watchdogState.runs[row.id];
    const seq = (existing?.lastSeq ?? 0) + 1;
    const at = clock();
    const observation = derivePromptObservation(row, {
      seq, at,
      provider: existing?.provider ?? V7_PROMPT_PROVIDER,
      sideEffectState: sideEffectStateForMode(row.mode),
    });
    const result = observeWatchdog(observation);
    return { observation, ...result };
  }

  /**
   * Final observation after the worker outcome returns. Completed runs report
   * success; failed/blocked runs report a bounded failure signature. A
   * read-only 'ask' run is side-effect free ('none'); a write-capable
   * execute/autonomous run is only 'reconciled' when the worker reported a
   * verified completion, otherwise it stays 'uncertain'.
   */
  function observePromptOutcome(runId, outcome) {
    assertHealthy();
    const row = readPromptRow(runId);
    if (!row) return null;
    const existing = watchdogState.runs[row.id];
    const seq = (existing?.lastSeq ?? 0) + 1;
    const at = clock();
    const status = typeof outcome?.status === 'string' ? outcome.status : 'unknown';
    const writeCapable = row.mode === 'execute' || row.mode === 'autonomous';
    const sideEffectState = writeCapable
      ? (status === 'completed' ? 'reconciled' : 'uncertain')
      : 'none';
    const failure = (status === 'failed' || status === 'blocked')
      ? { signature: `${status}:${typeof outcome?.code === 'string' && outcome.code ? outcome.code : 'unspecified'}`.slice(0, 160), kind: status }
      : undefined;
    const observation = derivePromptObservation(row, {
      seq, at,
      provider: existing?.provider ?? V7_PROMPT_PROVIDER,
      sideEffectState,
      success: status === 'completed',
      failure,
    });
    const result = observeWatchdog(observation);
    return { observation, ...result };
  }

  let lastPromptObservationProblem = null;
  /**
   * Called by the prompt worker wrapper. It must never throw and never change
   * worker behaviour. Progress is derived from the durable steps row.
   */
  function notePromptStep(runId, label, detail = '') {
    try {
      if (!isPromptProgressStep({ label, detail })) return null;
      const row = readPromptRow(runId);
      if (!row || row.status !== 'running') return null;
      return observePromptRun(runId);
    } catch (error) {
      lastPromptObservationProblem = {
        code: error?.code ?? 'v7/prompt-observation-failed', message: error?.message ?? String(error), at: clock(),
      };
      return null;
    }
  }

  function observeActivePromptRuns() {
    assertHealthy();
    let rows = [];
    try {
      rows = db.prepare("SELECT id FROM prompt_runs WHERE status = 'running' ORDER BY started_at ASC, rowid ASC").all();
    } catch { rows = []; }
    const results = [];
    for (const row of rows) {
      try {
        const result = observePromptRun(row.id);
        results.push({ runId: row.id, ok: true, decision: result?.decision?.action ?? null, condition: result?.decision?.condition ?? null, seq: result?.observation?.seq ?? null });
      } catch (error) {
        lastPromptObservationProblem = { runId: row.id, code: error?.code ?? 'v7/prompt-observation-failed', message: error?.message ?? String(error), at: clock() };
        results.push({ runId: row.id, ok: false, code: error?.code ?? 'v7/prompt-observation-failed' });
      }
    }
    return results;
  }

  function watchdogStatus({ eventLimit = 100 } = {}) {
    assertHealthy();
    const limit = Number.isInteger(eventLimit) ? Math.max(1, Math.min(eventLimit, V7_MAX_WATCHDOG_EVENTS)) : 100;
    const runs = Object.values(watchdogState.runs).map((run) => ({
      runId: run.runId,
      provider: run.provider,
      createdAt: run.createdAt,
      lastSeq: run.lastSeq,
      lastAt: run.lastAt,
      lastHeartbeatAt: run.lastHeartbeatAt,
      lastProgressAt: run.lastProgressAt,
      lastProgressTokens: run.lastProgressTokens,
      lastCondition: run.lastCondition,
      lastAction: run.lastAction,
      sideEffectState: run.sideEffectState,
      retriesUsed: run.retriesUsed,
      reassignmentsUsed: run.reassignmentsUsed,
      ownershipEpoch: run.ownershipEpoch,
      reassignAllowed: run.reassignAllowed,
      checkpoint: run.checkpoint,
      lastDecision: run.lastDecision,
    }));
    return {
      state: watchdogState,
      policy: watchdogState.policy,
      retryBudget: watchdogState.retryBudget,
      providerCircuits: watchdogState.providers,
      runs,
      runCount: runs.length,
      events: watchdogEvents.slice(-limit),
      eventCount: watchdogEvents.length,
      lastError: lastWatchdogError,
      lastPromptObservationProblem,
    };
  }

  // ---- hardware API ---------------------------------------------------------
  function resolveLoadedModels() {
    if (typeof loadedModels === 'function') {
      try { return loadedModels(); } catch (error) { lastHardwareError = error?.message ?? String(error); return undefined; }
    }
    if (Array.isArray(loadedModels)) return loadedModels;
    return undefined;
  }

  function resolveJobs() {
    if (typeof jobs === 'function') {
      try { return jobs(); } catch (error) { lastHardwareError = error?.message ?? String(error); return undefined; }
    }
    if (Array.isArray(jobs)) return jobs;
    return collectHardwareJobs(db, scheduler);
  }

  function resolveFacts() {
    if (typeof hostFacts === 'function') {
      try { return hostFacts() ?? {}; } catch (error) { lastHardwareError = error?.message ?? String(error); return {}; }
    }
    if (isRecord(hostFacts)) return hostFacts;
    return {};
  }

  // ---- C2 idle model release executor (explicit opt-in, default OFF) ------
  // Only entered from evaluateHardware(..., { releaseIdle: true }) when
  // hardwareUnload === true AND an unloadModel function was injected. The
  // evaluator's pure selection (managed, proven idle, !busy, !pinned,
  // state:'loaded', not awaiting-unload, past min-residency, failSafe=false)
  // is applied a second time to the freshest facts right before the call.
  const hardwareUnloadTimeout = Number.isFinite(Number(hardwareUnloadTimeoutMs)) && Number(hardwareUnloadTimeoutMs) > 0
    ? Math.min(Math.floor(Number(hardwareUnloadTimeoutMs)), 60_000)
    : V7_HARDWARE_UNLOAD_DEFAULTS.timeoutMs;
  const hardwareUnloadCooldown = Number.isFinite(Number(hardwareUnloadCooldownMs)) && Number(hardwareUnloadCooldownMs) >= 0
    ? Math.min(Math.floor(Number(hardwareUnloadCooldownMs)), 600_000)
    : V7_HARDWARE_UNLOAD_DEFAULTS.cooldownMs;
  const hardwareUnloadMaxCooldown = Number.isFinite(Number(hardwareUnloadMaxCooldownMs))
    && Number(hardwareUnloadMaxCooldownMs) >= hardwareUnloadCooldown
    ? Math.min(Math.floor(Number(hardwareUnloadMaxCooldownMs)), 24 * 60 * 60_000)
    : Math.max(hardwareUnloadCooldown, V7_HARDWARE_UNLOAD_DEFAULTS.maxCooldownMs);
  const hardwareUnloadInFlight = new Set();
  let lastHardwareUnloadError = null;

  const hardwareUnloadArmed = () => hardwareUnload === true && typeof unloadModel === 'function';

  function hardwareUnloadDisabledReason() {
    if (hardwareUnload !== true) return 'flag-off';
    if (typeof unloadModel !== 'function') return 'unload-runtime-unavailable';
    return null;
  }

  /** Clear awaitingUnload so the evaluator may select the id again later. */
  function clearHardwareAwaitingUnload(id) {
    const current = hardware.state;
    if (!isRecord(current) || !isRecord(current.modelLifecycle)) return false;
    const entry = current.modelLifecycle[id];
    if (!isRecord(entry) || entry.awaitingUnload !== true) return false;
    hardware.state = {
      ...current,
      modelLifecycle: { ...current.modelLifecycle, [id]: { ...entry, awaitingUnload: false } },
    };
    return true;
  }

  function pruneHardwareUnloadRecords() {
    const records = hardware.unloads?.records;
    if (!isRecord(records)) return;
    const ids = Object.keys(records);
    const max = V7_HARDWARE_UNLOAD_DEFAULTS.maxRecords;
    if (ids.length <= max) return;
    ids.sort((a, b) => (Number(records[b]?.lastAttemptAt ?? records[b]?.lastSkipAt ?? 0))
      - (Number(records[a]?.lastAttemptAt ?? records[a]?.lastSkipAt ?? 0)));
    for (const id of ids.slice(max)) delete records[id];
  }

  function hardwareUnloadStatus() {
    const state = hardware.unloads ?? emptyHardwareUnloadState();
    const records = Object.entries(state.records ?? {}).map(([id, rec]) => ({
      id,
      attempts: rec.attempts ?? 0,
      totalAttempts: rec.totalAttempts ?? 0,
      lastOutcome: rec.lastOutcome ?? null,
      lastAttemptAt: rec.lastAttemptAt ?? null,
      lastSuccessAt: rec.lastSuccessAt ?? null,
      lastSkipAt: rec.lastSkipAt ?? null,
      lastSkipReason: rec.lastSkipReason ?? null,
      lastError: rec.lastError ?? null,
      nextAttemptAt: rec.nextAttemptAt ?? null,
      nextRetryAt: Number.isFinite(rec.nextAttemptAt) ? new Date(rec.nextAttemptAt).toISOString() : null,
    })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const pendingReleaseIds = [];
    const lifecycle = hardware.state?.modelLifecycle;
    if (isRecord(lifecycle)) {
      for (const [id, entry] of Object.entries(lifecycle)) {
        if (isRecord(entry) && entry.awaitingUnload === true) pendingReleaseIds.push(id);
      }
    }
    pendingReleaseIds.sort();
    return {
      enabled: hardwareUnload === true,
      armed: hardwareUnloadArmed(),
      disabledReason: hardwareUnloadDisabledReason(),
      policy: {
        optIn: true, defaultOff: true, unloadOnly: true, warmEvictOnly: true,
        neverDeletes: true, neverPulls: true, neverKills: true, boundedTimeout: true,
      },
      timeoutMs: hardwareUnloadTimeout,
      retryCooldownMs: hardwareUnloadCooldown,
      maxRetryCooldownMs: hardwareUnloadMaxCooldown,
      inFlightIds: [...hardwareUnloadInFlight].sort(),
      pendingReleaseIds,
      lastError: lastHardwareUnloadError,
      last: state.last ? {
        ...state.last,
        release: state.last.release ? { ...state.last.release, reasonCodes: [...(state.last.release.reasonCodes ?? [])] } : null,
      } : null,
      totals: { ...state.totals },
      records,
    };
  }

  function recordHardwareUnloadSkip(id, reason, atMs, nextAttemptAt) {
    const state = hardware.unloads;
    const rec = isRecord(state.records[id]) ? state.records[id] : {
      attempts: 0, totalAttempts: 0, lastAttemptAt: null, lastSuccessAt: null,
      lastSkipAt: null, lastOutcome: null, lastError: null, lastSkipReason: null, nextAttemptAt: null,
    };
    rec.lastSkipAt = atMs;
    rec.lastOutcome = 'skipped';
    rec.lastSkipReason = reason;
    state.records[id] = rec;
    state.totals.skipped += 1;
    state.last = {
      id, at: atMs, ok: false, outcome: 'skipped', error: null, reason, durationMs: 0,
      nextAttemptAt: Number.isFinite(nextAttemptAt) ? nextAttemptAt : (Number.isFinite(rec.nextAttemptAt) ? rec.nextAttemptAt : null),
      release: null,
    };
    persist();
    recordAuditEvent('v7.model_unload_skipped', { modelId: id, reason, at: atMs }, {
      dedupeKey: `v7:unload-skip:${id}:${reason}`, minIntervalMs: 60_000,
    });
  }

  function scheduleHardwareUnload(id, release, report, selectionNowMs) {
    if (!hardwareUnloadArmed()) return false;
    if (typeof id !== 'string' || !id.trim()) return false;
    if (hardwareUnloadInFlight.has(id)) return false;
    const state = hardware.unloads;
    const existing = state.records[id];
    if (existing && Number.isFinite(existing.nextAttemptAt) && selectionNowMs < existing.nextAttemptAt) {
      clearHardwareAwaitingUnload(id);
      recordHardwareUnloadSkip(id, 'cooldown', selectionNowMs, existing.nextAttemptAt);
      return false;
    }
    hardwareUnloadInFlight.add(id);
    const idleThresholdMs = Number.isFinite(report?.profile?.preset?.modelIdleMs) ? report.profile.preset.modelIdleMs : null;
    const startedAtMs = clock();
    const releaseSummary = {
      reasonCodes: Array.isArray(release?.reasonCodes) ? release.reasonCodes.filter((code) => typeof code === 'string').slice(0, 10) : [],
      idleMs: Number.isFinite(release?.idleMs) ? release.idleMs : null,
      bytes: Number.isFinite(release?.bytes) ? release.bytes : null,
    };
    recordAuditEvent('v7.model_unload_requested', {
      modelId: id, reasonCodes: releaseSummary.reasonCodes, idleMs: releaseSummary.idleMs,
      bytes: releaseSummary.bytes, budget: report?.models?.budget ?? null,
      profile: report?.profile?.requested ?? null, at: startedAtMs,
    });

    void (async () => {
      let outcome = 'failed';
      let errorText = null;
      let skipReason = null;
      try {
        if (typeof refreshLoadedModels === 'function') {
          const refreshMs = Math.min(hardwareUnloadTimeout, V7_HARDWARE_UNLOAD_DEFAULTS.refreshTimeoutMs);
          try {
            const refreshed = await withBoundedTimeout(
              Promise.resolve().then(() => refreshLoadedModels()),
              refreshMs,
              `model inventory refresh timed out after ${refreshMs} ms`,
            );
            if (refreshed && refreshed.ok === false) {
              throw new Error(refreshed.error || 'model inventory unavailable');
            }
          } catch (refreshError) {
            const wrapped = new Error(`model inventory refresh failed: ${shortErrorMessage(refreshError)}`);
            wrapped.code = 'v7/unload-inventory-failed';
            throw wrapped;
          }
        }
        // Re-validate against the freshest loadedModels facts immediately
        // before the unload call. A model that became busy/pinned/loading or
        // is no longer idle is skipped (never unloaded).
        const currentModels = resolveLoadedModels();
        const current = Array.isArray(currentModels)
          ? currentModels.find((model) => isRecord(model) && model.id === id)
          : undefined;
        const blocked = loadedModelReleaseEligibility(current, { idleThresholdMs, nowMs: clock() });
        if (blocked) {
          skipReason = blocked;
          outcome = 'skipped';
          clearHardwareAwaitingUnload(id);
        } else {
          await withBoundedTimeout(
            Promise.resolve().then(() => unloadModel(id)),
            hardwareUnloadTimeout,
            `model unload timed out after ${hardwareUnloadTimeout} ms`,
          );
          outcome = 'released';
          try { if (typeof noteModelUnloaded === 'function') noteModelUnloaded(id); } catch { /* cache bookkeeping only */ }
        }
      } catch (error) {
        outcome = 'failed';
        errorText = shortErrorMessage(error);
      } finally {
        try {
          const finishedAt = clock();
          const durationMs = Math.max(0, finishedAt - startedAtMs);
          const rec = isRecord(state.records[id]) ? state.records[id] : {
            attempts: 0, totalAttempts: 0, lastAttemptAt: null, lastSuccessAt: null,
            lastSkipAt: null, lastOutcome: null, lastError: null, lastSkipReason: null, nextAttemptAt: null,
          };
          if (outcome === 'released') {
            rec.attempts = 0;
            rec.totalAttempts += 1;
            rec.lastAttemptAt = finishedAt;
            rec.lastSuccessAt = finishedAt;
            rec.lastError = null;
            rec.lastOutcome = 'released';
            rec.nextAttemptAt = finishedAt + hardwareUnloadCooldown;
            state.totals.attempted += 1;
            state.totals.released += 1;
            lastHardwareUnloadError = null;
            recordAuditEvent('v7.model_unloaded', { modelId: id, durationMs, at: finishedAt });
          } else if (outcome === 'skipped') {
            rec.lastSkipAt = finishedAt;
            rec.lastOutcome = 'skipped';
            rec.lastSkipReason = skipReason;
            state.totals.skipped += 1;
            recordAuditEvent('v7.model_unload_skipped', { modelId: id, reason: skipReason, at: finishedAt }, {
              dedupeKey: `v7:unload-skip:${id}:${skipReason}`, minIntervalMs: 60_000,
            });
          } else {
            rec.attempts = Math.max(1, (rec.attempts || 0) + 1);
            rec.totalAttempts += 1;
            rec.lastAttemptAt = finishedAt;
            rec.lastError = errorText;
            rec.lastOutcome = 'failed';
            rec.nextAttemptAt = finishedAt + Math.min(
              hardwareUnloadMaxCooldown,
              hardwareUnloadCooldown * 2 ** (rec.attempts - 1),
            );
            state.totals.attempted += 1;
            state.totals.failed += 1;
            lastHardwareUnloadError = errorText;
            clearHardwareAwaitingUnload(id);
            recordAuditEvent('v7.model_unload_failed', {
              modelId: id, error: errorText, attempt: rec.attempts,
              nextAttemptAt: rec.nextAttemptAt, at: finishedAt,
            });
          }
          state.records[id] = rec;
          pruneHardwareUnloadRecords();
          state.last = {
            id, at: finishedAt, ok: outcome === 'released', outcome, error: errorText,
            reason: skipReason, durationMs,
            nextAttemptAt: Number.isFinite(rec.nextAttemptAt) ? rec.nextAttemptAt : null,
            release: releaseSummary,
          };
          persist();
        } finally {
          hardwareUnloadInFlight.delete(id);
        }
      }
    })();
    return true;
  }

  function evaluateHardware(requestedProfile, evaluationOptions = {}) {
    assertHealthy();
    lastHardwareError = null;
    const chosen = requestedProfile === undefined
      ? hardware.profile
      : normalizeV7HardwareProfile(requestedProfile);
    if (!chosen) throw new V7RuntimeError('v7/invalid-profile', `profile must be one of: ${HARDWARE_PROFILE_IDS.join(', ')}`, 400);
    const facts = resolveFacts();
    const jobList = resolveJobs();
    const modelList = resolveLoadedModels();
    const snapshot = buildHardwareSnapshot(facts, { jobs: jobList, loadedModels: modelList });
    const nowMs = clock();
    const evaluation = {
      now: nowMs,
      profile: chosen,
      ...(hardware.state ? { state: hardware.state } : {}),
      ...(isRecord(hardwareThresholds) ? { thresholds: hardwareThresholds } : {}),
    };
    // Explicit opt-in only: the default/read-only evaluations never enter the
    // evaluator's release cycle and never call the injected unloadModel.
    const releaseRequested = evaluationOptions?.releaseIdle === true && hardwareUnloadArmed();
    const selections = [];
    let report;
    if (releaseRequested) {
      const cycle = runHardwareIntelligenceCycle(snapshot, {
        ...evaluation,
        releaseIdleModel: (id, release) => selections.push({ id, release }),
      });
      report = cycle.report;
    } else {
      report = evaluateHardwareIntelligence(snapshot, evaluation);
    }
    hardware = { ...hardware, profile: chosen, state: report.state, evaluatedAt: report.evaluatedAt };
    persist();
    if (releaseRequested) {
      const factsUsable = report.failSafe?.active !== true
        && report.factsComplete === true
        && report.availability?.modelResidency === 'available';
      if (!factsUsable) {
        // Belt and braces: the pure evaluator already returns no ids when
        // facts are incomplete/fail-safe, but never start an unload on
        // incomplete facts even if a future evaluator change regressed that.
        let changed = false;
        for (const selection of selections) changed = clearHardwareAwaitingUnload(selection.id) || changed;
        if (changed) persist();
      } else {
        for (const selection of selections) {
          try {
            scheduleHardwareUnload(selection.id, selection.release, report, nowMs);
          } catch (error) { lastHardwareError = error?.message ?? String(error); }
        }
      }
    }
    return {
      ...report,
      context: {
        source: 'hostResourceFacts+scheduler+models',
        jobs: Array.isArray(jobList) ? jobList.length : null,
        loadedModelsProvided: Array.isArray(modelList),
        lastError: lastHardwareError,
        release: hardwareUnloadStatus(),
      },
    };
  }

  function setHardwareProfile(profile) {
    const chosen = normalizeV7HardwareProfile(profile);
    if (!chosen) throw new V7RuntimeError('v7/invalid-profile', `profile must be one of: ${HARDWARE_PROFILE_IDS.join(', ')}`, 400);
    // Persist the explicit profile choice even if the live evaluation fails
    // (e.g. the host probe throws); the next evaluation uses it.
    hardware = { ...hardware, profile: chosen };
    persist();
    return evaluateHardware(chosen, { releaseIdle: true });
  }

  function runtimeStatus() {
    if (stateError) return { ok: false, code: 'v7/state-unreadable', error: stateError };
    const snap = ledger.snapshot({ at: clock() });
    return {
      ok: true,
      budget: {
        revision: ledger.revision,
        currency: ledger.currency,
        timezone: ledger.timezone,
        limitCount: ledger.listLimits().length,
        outstandingCount: snap.outstanding.count,
        outstandingMinor: snap.outstanding.amountMinor,
        complete: snap.complete,
      },
      watchdog: {
        runCount: Object.keys(watchdogState.runs).length,
        retryBudget: watchdogState.retryBudget,
        eventCount: watchdogEvents.length,
        lastError: lastWatchdogError,
        lastPromptObservationProblem,
      },
      hardware: {
        profile: hardware.profile,
        hasState: Boolean(hardware.state),
        evaluatedAt: hardware.evaluatedAt,
        lastError: lastHardwareError,
        release: hardwareUnloadStatus(),
      },
    };
  }

  // ---- claim-time enforcement methods (opt-in) -----------------------------
  function recordAuditEvent(action, payload, { dedupeKey = null, minIntervalMs = 60_000 } = {}) {
    try {
      if (dedupeKey) {
        const nowMs = clock();
        const previous = lastAuditByKey.get(dedupeKey);
        if (previous && previous.code === (payload?.code ?? null) && nowMs - previous.at < minIntervalMs) return false;
        lastAuditByKey.set(dedupeKey, { code: payload?.code ?? null, at: nowMs });
      }
      db.prepare(`INSERT INTO audit_events (id, ts, project_id, work_item_id, action, payload_json)
        VALUES (?,?,?,?,?,?)`).run(
        `ae_v7_${randomUUID().slice(0, 16)}`,
        new Date(clock()).toISOString(),
        typeof payload?.projectId === 'string' ? payload.projectId : null,
        typeof payload?.workItemId === 'string' ? payload.workItemId : null,
        action, JSON.stringify(payload ?? {}),
      );
      return true;
    } catch { return false; }
  }

  function recordAdmissionBlock(kind, info = {}) {
    const payload = {
      kind,
      code: typeof info.code === 'string' ? info.code : `${kind}_blocked`,
      reason: typeof info.reason === 'string' ? info.reason.slice(0, 400) : null,
      runId: typeof info.runId === 'string' ? info.runId : null,
      projectId: typeof info.projectId === 'string' ? info.projectId : null,
      workItemId: typeof info.workItemId === 'string' ? info.workItemId : null,
      ...(info.cap !== undefined ? { cap: info.cap } : {}),
      ...(info.failSafe !== undefined ? { failSafe: info.failSafe } : {}),
      ...(info.metric !== undefined ? { metric: info.metric } : {}),
      at: clock(),
    };
    return recordAuditEvent('v7.admission_blocked', payload, {
      dedupeKey: `admission:${kind}:${payload.runId ?? ''}:${payload.code}`,
      minIntervalMs: 60_000,
    });
  }

  function findLedgerReservation(reservationId) {
    if (typeof reservationId !== 'string' || !reservationId) return null;
    try { return ledger.listReservations().find((entry) => entry.id === reservationId) ?? null; }
    catch { return null; }
  }

  function promptBudgetScope(run, estimate) {
    let project = null;
    try { project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(run.project_id) ?? null; } catch { project = null; }
    if (!project || typeof project.workspace_id !== 'string' || !project.workspace_id) {
      throw new V7RuntimeError('v7/budget-scope-unavailable', `prompt project "${run.project_id}" has no resolvable workspace`, 400);
    }
    const scope = { workspaceId: project.workspace_id, projectId: run.project_id };
    if (typeof ownerUserId === 'string' && ownerUserId) scope.accountId = ownerUserId;
    if (typeof run.work_item_id === 'string' && run.work_item_id) scope.taskId = run.work_item_id;
    if (isRecord(estimate?.scope)) Object.assign(scope, estimate.scope);
    return scope;
  }

  function resolvePromptEstimate(run) {
    if (typeof promptCostEstimator === 'function') {
      try {
        const result = promptCostEstimator(run, { now: clock(), db, ownerUserId });
        if (result && typeof result.then === 'function') {
          return { estimate: null, source: 'external-estimator', error: 'cost estimator must be synchronous' };
        }
        if (result !== null && result !== undefined) {
          const normalized = normalizePromptCostEstimate(result);
          if (normalized.error) return { estimate: null, source: null, error: normalized.error };
          return { estimate: normalized.estimate, source: normalized.source, error: null };
        }
      } catch (error) {
        return { estimate: null, source: 'external-estimator', error: `cost estimator failed: ${error?.message ?? error}` };
      }
    }
    const fallback = defaultPromptCostEstimate(db, run);
    if (fallback) {
      const normalized = normalizePromptCostEstimate(fallback);
      if (!normalized.error) return { estimate: normalized.estimate, source: normalized.source, error: null };
    }
    return { estimate: null, source: 'default:unpriced', error: null };
  }

  function applicableBudgetLimits(scope) {
    let limits = [];
    try { limits = ledger.listLimits(); } catch { limits = []; }
    return limits.filter((limit) => {
      const key = BUDGET_SCOPE_ID_KEYS[limit.scope];
      return Boolean(key) && typeof scope[key] === 'string' && scope[key] === limit.scopeId;
    });
  }

  function buildPromptBudgetRequest(run, estimate, scope) {
    const request = { scope, category: estimate.category ?? 'prompt', pricing: estimate.pricing };
    if (estimate.estimatedMaxMinor !== undefined) request.estimatedMaxMinor = estimate.estimatedMaxMinor;
    if (estimate.ceilingMinor !== undefined) request.ceilingMinor = estimate.ceilingMinor;
    request.estimatedMaxTokens = estimate.estimatedMaxTokens === undefined ? 0 : estimate.estimatedMaxTokens;
    request.estimatedMaxTimeMs = estimate.estimatedMaxTimeMs === undefined ? 0 : estimate.estimatedMaxTimeMs;
    request.unattended = estimate.unattended === true;
    if (estimate.profileId !== undefined) request.profileId = estimate.profileId;
    request.usesPaidApi = estimate.usesPaidApi === true;
    if (estimate.billingPermissionId !== undefined) request.billingPermissionId = estimate.billingPermissionId;
    request.ttlMs = Number.isInteger(estimate.ttlMs) && estimate.ttlMs > 0
      ? estimate.ttlMs
      : Math.max(ledger.reservationTtlMs, V7_PROMPT_RESERVATION_DEFAULT_TTL_MS);
    request.note = `${V7_PROMPT_RESERVATION_NOTE_PREFIX}${run.id}`.slice(0, 500);
    return request;
  }

  function briefBudgetDecision(decision) {
    return {
      allowed: decision.allowed === true,
      code: decision.code ?? null,
      reason: typeof decision.reason === 'string' ? decision.reason : '',
      source: decision.source ?? null,
      estimate: decision.estimate ?? null,
      applicableLimits: decision.applicableLimits ?? null,
      reservationId: decision.reservationId ?? null,
      ...(decision.idempotent ? { idempotent: true } : {}),
      ...(decision.metric !== undefined ? { metric: decision.metric } : {}),
      ...(decision.requiresCeiling ? { requiresCeiling: true } : {}),
      ...(decision.blockedBy ? { blockedBy: decision.blockedBy } : {}),
      ...(Array.isArray(decision.warnings) && decision.warnings.length ? { warnings: decision.warnings.slice(0, 10) } : {}),
    };
  }

  /**
   * Pure decision for one prompt claim: does an applicable budget allow it and
   * what would be reserved? Never holds unless reserve=true. Every path that
   * mentions a configured limit without a bounded estimate denies (unknown is
   * not zero); a scope with no applicable limit stays allowed.
   */
  function computePromptBudgetDecision(run, { reserve = false } = {}) {
    const resolved = resolvePromptEstimate(run);
    let scope = null;
    let scopeError = null;
    try {
      scope = promptBudgetScope(run, resolved.estimate);
      validateBudgetScope(scope);
    } catch (error) { scopeError = error; }
    if (scopeError) {
      return { allowed: false, code: scopeError?.code ?? 'v7/budget-scope-unavailable', reason: scopeError?.message ?? String(scopeError), source: resolved.source, estimate: null, applicableLimits: 0 };
    }
    const applicable = applicableBudgetLimits(scope);
    const estimateSummary = resolved.estimate
      ? {
        pricing: resolved.estimate.pricing,
        estimatedMaxMinor: resolved.estimate.estimatedMaxMinor ?? null,
        ceilingMinor: resolved.estimate.ceilingMinor ?? null,
        tokens: resolved.estimate.estimatedMaxTokens ?? null,
        timeMs: resolved.estimate.estimatedMaxTimeMs ?? null,
        usesPaidApi: resolved.estimate.usesPaidApi === true,
      }
      : null;
    const base = { runId: run.id, source: resolved.source, estimate: estimateSummary, applicableLimits: applicable.length, scope };
    if (!resolved.estimate) {
      if (resolved.error) {
        return { ...base, allowed: false, code: 'budget_estimate_invalid', reason: `no bounded cost estimate: ${resolved.error}` };
      }
      if (applicable.length > 0) {
        return { ...base, allowed: false, code: 'budget_estimate_unavailable', reason: `${applicable.length} configured budget limit(s) apply and no bounded cost estimate exists; an unpriced prompt is never treated as zero` };
      }
      return { ...base, allowed: true, code: 'no_applicable_limits_no_estimate', reason: 'no applicable budget limit and no bounded cost estimate; the prompt is not blocked by budget enforcement' };
    }
    const estimate = resolved.estimate;
    const hasTokens = applicable.some((limit) => limit.dailyTokens !== undefined || limit.monthlyTokens !== undefined);
    const hasTime = applicable.some((limit) => limit.dailyTimeMs !== undefined || limit.monthlyTimeMs !== undefined);
    if (hasTokens && estimate.estimatedMaxTokens === undefined) {
      return { ...base, allowed: false, code: 'budget_estimate_unavailable', metric: 'tokens', reason: 'a configured token limit applies but the bounded estimate has no token maximum; refusing to reserve zero tokens' };
    }
    if (hasTime && estimate.estimatedMaxTimeMs === undefined) {
      return { ...base, allowed: false, code: 'budget_estimate_unavailable', metric: 'timeMs', reason: 'a configured time limit applies but the bounded estimate has no time maximum; refusing to reserve zero milliseconds' };
    }
    const request = buildPromptBudgetRequest(run, estimate, scope);
    let decision;
    try {
      decision = reserve ? ledger.reserve(request) : ledger.check(request);
    } catch (error) {
      return { ...base, allowed: false, code: error?.code ?? 'budget_gate_error', reason: error?.message ?? String(error) };
    }
    const out = { ...base, allowed: decision.allowed === true, code: decision.allowed ? (reserve ? 'reserved' : 'allowed') : (decision.code ?? 'budget_denied'), reason: decision.reason ?? '' };
    if (decision.allowed) {
      if (reserve) { out.reservationId = decision.reservationId; out.reservation = decision.reservation ?? null; }
    } else {
      if (decision.blockedBy) out.blockedBy = decision.blockedBy;
      if (decision.requiresCeiling) out.requiresCeiling = true;
      if (Array.isArray(decision.failedChecks)) out.failedChecks = decision.failedChecks.slice(0, 10);
    }
    if (Array.isArray(decision.warnings) && decision.warnings.length) out.warnings = decision.warnings.slice(0, 10);
    return out;
  }

  function reservePromptBudget(runArg) {
    if (!budgetEnforcement) return { allowed: true, skipped: true, code: 'budget_enforcement_disabled', reason: 'budget claim enforcement is opt-in and disabled' };
    assertHealthy();
    const runId = typeof runArg === 'string' ? runArg : runArg?.id;
    if (typeof runId !== 'string' || !runId) return { allowed: false, code: 'budget_invalid_prompt', reason: 'a prompt run id is required' };
    let row = null;
    try { row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { row = null; }
    if (!row) return { allowed: false, code: 'budget_prompt_missing', reason: `prompt run "${runId}" does not exist` };

    // Idempotency: an outstanding reservation recorded for this run is reused,
    // never reserved a second time (including after a crash/restart).
    const existing = enforcement.promptReservations[row.id];
    if (isRecord(existing) && typeof existing.reservationId === 'string' && existing.reservationId) {
      const ledgerReservation = findLedgerReservation(existing.reservationId);
      if (ledgerReservation && ledgerReservation.status === 'reserved') {
        const reused = briefBudgetDecision({
          allowed: true, code: 'already_reserved', reason: 'an outstanding budget reservation already exists for this prompt run',
          idempotent: true, reservationId: existing.reservationId, source: existing.source ?? null,
          estimate: existing.estimate ?? null, applicableLimits: existing.applicableLimits ?? null,
        });
        lastBudgetGate = { at: clock(), runId: row.id, ...reused };
        return reused;
      }
      if (ledgerReservation) {
        if (existing.status !== ledgerReservation.status) { existing.status = ledgerReservation.status; existing.syncedAt = clock(); persist(); }
      } else {
        delete enforcement.promptReservations[row.id];
        persist();
      }
    }

    let decision;
    try { decision = computePromptBudgetDecision(row, { reserve: true }); }
    catch (error) {
      decision = { allowed: false, code: error?.code ?? 'budget_gate_error', reason: error?.message ?? String(error), source: null, estimate: null, applicableLimits: 0 };
    }
    if (decision.allowed === true && decision.reservationId) {
      const reservation = decision.reservation ?? null;
      enforcement.promptReservations[row.id] = {
        runId: row.id,
        reservationId: decision.reservationId,
        createdAt: clock(),
        attempt: Number.isInteger(row.attempts) ? row.attempts : null,
        source: decision.source ?? null,
        pricing: reservation?.pricing ?? decision.estimate?.pricing ?? null,
        reserved: reservation?.reserved ?? null,
        estimate: decision.estimate ?? null,
        applicableLimits: decision.applicableLimits ?? 0,
        status: 'reserved',
      };
      try { persist(); }
      catch (error) {
        try { ledger.releaseReservation(decision.reservationId, { reason: 'v7 enforcement state could not be persisted' }); } catch { /* best effort */ }
        delete enforcement.promptReservations[row.id];
        decision = { ...decision, allowed: false, code: 'budget_state_persist_failed', reason: error?.message ?? String(error), reservationId: null, reservation: null };
      }
    }
    const summary = briefBudgetDecision(decision);
    lastBudgetGate = { at: clock(), runId: row.id, ...summary };
    if (summary.allowed === false) {
      recordAdmissionBlock('budget', {
        runId: row.id, projectId: row.project_id, workItemId: row.work_item_id ?? null,
        code: summary.code ?? 'budget_denied', reason: summary.reason, ...(summary.metric ? { metric: summary.metric } : {}),
      });
    }
    return summary;
  }

  function preflightPromptBudget(runArg) {
    if (!budgetEnforcement) return { allowed: true, skipped: true, code: 'budget_enforcement_disabled', reason: 'budget claim enforcement is opt-in and disabled' };
    assertHealthy();
    const runId = typeof runArg === 'string' ? runArg : runArg?.id;
    if (typeof runId !== 'string' || !runId) return { allowed: false, code: 'budget_invalid_prompt', reason: 'a prompt run id is required' };
    let row = null;
    try { row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { row = null; }
    if (!row) return { allowed: false, code: 'budget_prompt_missing', reason: `prompt run "${runId}" does not exist` };
    try { return briefBudgetDecision(computePromptBudgetDecision(row, { reserve: false })); }
    catch (error) { return { allowed: false, code: error?.code ?? 'budget_gate_error', reason: error?.message ?? String(error) }; }
  }

  function releasePromptBudget(runId, { reason = 'v7 prompt gate released before dispatch' } = {}) {
    if (!budgetEnforcement) return { ok: true, skipped: true };
    assertHealthy();
    const record = enforcement.promptReservations[runId];
    if (!isRecord(record) || typeof record.reservationId !== 'string') return { ok: true, skipped: true, reason: 'no reservation recorded for this prompt' };
    const ledgerReservation = findLedgerReservation(record.reservationId);
    if (!ledgerReservation) {
      record.status = 'missing'; record.finalizedAt = clock(); persist();
      return { ok: true, missing: true };
    }
    if (ledgerReservation.status !== 'reserved') {
      record.status = ledgerReservation.status; record.finalizedAt = record.finalizedAt ?? clock(); persist();
      return { ok: true, alreadyFinalized: true, status: ledgerReservation.status };
    }
    try {
      ledger.releaseReservation(record.reservationId, { reason: String(reason).slice(0, 450), at: clock() });
      record.status = 'released'; record.finalizedAt = clock(); record.outcome = 'released';
      record.releaseReason = String(reason).slice(0, 450);
      persist();
      return { ok: true, released: true, reservationId: record.reservationId };
    } catch (error) {
      const after = findLedgerReservation(record.reservationId);
      if (after && after.status !== 'reserved') {
        record.status = after.status; record.finalizedAt = record.finalizedAt ?? clock(); persist();
        return { ok: true, alreadyFinalized: true, status: after.status };
      }
      return { ok: false, code: error?.code ?? 'budget_release_failed', reason: error?.message ?? String(error) };
    }
  }

  function validateActualUsage(raw) {
    if (!isRecord(raw)) return null;
    const amountMinor = raw.amountMinor;
    const tokens = raw.tokens === undefined ? 0 : raw.tokens;
    const timeMs = raw.timeMs === undefined ? 0 : raw.timeMs;
    for (const value of [amountMinor, tokens, timeMs]) {
      if (!Number.isInteger(value) || value < 0) return null;
    }
    const kind = ['measured', 'estimated', 'included'].includes(raw.kind) ? raw.kind : 'measured';
    if (kind === 'included' && amountMinor !== 0) return null;
    return { amountMinor, tokens, timeMs, kind };
  }

  /**
   * Settle the prompt's reservation after its worker outcome. Completed runs
   * reconcile the reserved maximum as an `estimated` actual (or the measured
   * actual from the optional v7PromptCostActual seam, with an explicit
   * allowOverrun so a real overspend is recorded as an overrun rather than
   * hidden); failed/blocked/cancelled/aborted outcomes release the whole hold.
   */
  function finalizePromptBudget(runId, outcome, { aborted = false, shutdown = false } = {}) {
    if (!budgetEnforcement) return { ok: true, skipped: true };
    assertHealthy();
    const record = enforcement.promptReservations[runId];
    if (!isRecord(record) || typeof record.reservationId !== 'string') return { ok: true, skipped: true, reason: 'no reservation recorded for this prompt' };
    const ledgerReservation = findLedgerReservation(record.reservationId);
    if (!ledgerReservation) {
      record.status = 'missing'; record.finalizedAt = clock(); persist();
      return { ok: true, missing: true };
    }
    if (ledgerReservation.status !== 'reserved') {
      if (record.status !== ledgerReservation.status) { record.status = ledgerReservation.status; record.finalizedAt = record.finalizedAt ?? clock(); persist(); }
      return { ok: true, alreadyFinalized: true, status: ledgerReservation.status };
    }
    // A graceful scheduler stop aborts the worker with reason 'shutdown' and
    // returns the row to `queued` for recovery. Keep the hold outstanding so
    // the next claim (same or restarted runtime) reuses it instead of
    // releasing and later reserving a second time.
    if (shutdown) {
      return {
        ok: true, kept: true, reservationId: record.reservationId,
        reason: 'prompt paused for graceful shutdown; reservation kept for the next claim',
      };
    }
    let row = null;
    try { row = db.prepare('SELECT id, status, cancel_requested, mode FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { row = null; }
    const cancelled = aborted || row?.cancel_requested === 1 || outcome?.status === 'cancelled';
    const success = outcome?.status === 'completed' && !cancelled;
    if (!success) {
      const status = cancelled ? 'cancelled' : (typeof outcome?.status === 'string' ? outcome.status : 'unknown');
      return releasePromptBudget(runId, { reason: `v7 prompt ${status}: reservation released without invented usage` });
    }
    let actual = null;
    if (typeof promptCostActual === 'function') {
      try {
        actual = validateActualUsage(promptCostActual(row, outcome, {
          reservation: ledgerReservation, estimate: record.estimate, record: { ...record },
        }));
      } catch { actual = null; }
    }
    let source = 'actual-hook';
    let kind = actual?.kind ?? 'estimated';
    if (!actual) {
      actual = {
        amountMinor: ledgerReservation.reserved.amountMinor,
        tokens: ledgerReservation.reserved.tokens,
        timeMs: ledgerReservation.reserved.timeMs,
      };
      kind = 'estimated';
      source = 'reserved-estimate';
    }
    try {
      const reconciliation = ledger.reconcile(record.reservationId, {
        amountMinor: actual.amountMinor, tokens: actual.tokens, timeMs: actual.timeMs,
      }, {
        kind, allowOverrun: true, at: clock(),
        note: source === 'reserved-estimate'
          ? 'v7 prompt completion reconciled at the reserved estimate'
          : 'v7 prompt completion reconciled from the actual-usage seam',
      });
      if (reconciliation.reconciled === false) {
        record.status = 'reconcile_failed'; record.finalizedAt = clock();
        record.lastError = reconciliation.code ?? 'actual_exceeds_reservation';
        persist();
        return { ok: false, code: record.lastError, reconciliation };
      }
      record.status = 'reconciled'; record.finalizedAt = clock(); record.outcome = 'completed';
      record.reconcileKind = kind; record.reconcileSource = source;
      record.actual = { amountMinor: actual.amountMinor, tokens: actual.tokens, timeMs: actual.timeMs };
      if (reconciliation.overrun) record.overrun = reconciliation.overrun;
      persist();
      return { ok: true, reconciled: true, kind, source, reservationId: record.reservationId, overrun: reconciliation.overrun ?? null, capBreached: reconciliation.capBreached === true };
    } catch (error) {
      const after = findLedgerReservation(record.reservationId);
      if (after && after.status !== 'reserved') {
        record.status = after.status; record.finalizedAt = record.finalizedAt ?? clock();
        persist();
        return { ok: true, alreadyFinalized: true, status: after.status };
      }
      return { ok: false, code: error?.code ?? 'budget_reconcile_failed', reason: error?.message ?? String(error) };
    }
  }

  /** Release reservations whose prompt is already terminal/missing (crash sweep). */
  function sweepPromptBudgetHolds() {
    if (!budgetEnforcement) return { checked: 0, released: 0 };
    assertHealthy();
    let checked = 0; let released = 0; let dirty = false;
    for (const [runId, record] of Object.entries(enforcement.promptReservations)) {
      if (!isRecord(record) || record.status !== 'reserved' || typeof record.reservationId !== 'string') continue;
      checked += 1;
      const ledgerReservation = findLedgerReservation(record.reservationId);
      if (!ledgerReservation) {
        record.status = 'missing'; record.finalizedAt = clock(); dirty = true; continue;
      }
      if (ledgerReservation.status !== 'reserved') {
        record.status = ledgerReservation.status; record.finalizedAt = record.finalizedAt ?? clock(); dirty = true; continue;
      }
      let row = null;
      try { row = db.prepare('SELECT id, status FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { row = null; }
      const stillClaimable = row && (row.status === 'queued' || row.status === 'running');
      if (!stillClaimable) {
        try {
          ledger.releaseReservation(record.reservationId, {
            reason: `v7 prompt run is ${row ? row.status : 'missing'}; releasing an orphaned reservation`, at: clock(),
          });
          record.status = 'released'; record.finalizedAt = clock();
          record.outcome = row ? row.status : 'missing'; record.releaseReason = 'orphaned hold sweep';
          released += 1; dirty = true;
        } catch { /* the ledger already moved on; sync below on the next sweep */ }
      }
    }
    if (dirty) persist();
    return { checked, released };
  }

  function hardwareAdmissionDecision() {
    try {
      assertHealthy();
      const report = evaluateHardware(undefined, { releaseIdle: true });
      const hardwareMax = Number.isInteger(report?.limits?.maxConcurrency) ? report.limits.maxConcurrency : 0;
      const configured = Number.isFinite(scheduler?.concurrency) ? scheduler.concurrency : null;
      const cap = configured === null ? hardwareMax : Math.min(configured, hardwareMax);
      const failSafe = report?.failSafe?.active === true;
      const reasonCodes = Array.isArray(report?.reasonCodes) ? report.reasonCodes.slice(0, 25) : [];
      const missing = Array.isArray(report?.missingRequiredMetrics) ? report.missingRequiredMetrics.slice(0, 25) : [];
      let code = null; let reason = null;
      if (failSafe) {
        code = 'hardware_facts_incomplete';
        reason = `hardware facts incomplete: fail-safe active${missing.length ? ` (${missing.join(', ')})` : ''}; no new prompt claims`;
      } else if (cap <= 0) {
        code = 'hardware_cap_zero';
        reason = `hardware effective max concurrency is 0${reasonCodes.length ? ` (${reasonCodes.join(', ')})` : ''}; no new prompt claims`;
      }
      const decision = {
        allowed: cap > 0, cap: Math.max(0, cap), configuredConcurrency: configured,
        hardwareMaxConcurrency: hardwareMax, failSafe, code, reason, reasonCodes, missingRequiredMetrics: missing,
        profile: report?.profile?.requested ?? report?.profile?.name ?? null,
        evaluatedAt: report?.evaluatedAt ?? null,
      };
      lastHardwareAdmission = { at: clock(), ...decision };
      if (!decision.allowed) recordAdmissionBlock('hardware', { code: decision.code, reason: decision.reason, cap: decision.cap, failSafe });
      return decision;
    } catch (error) {
      lastHardwareError = error?.message ?? String(error);
      const decision = {
        allowed: false, cap: 0, configuredConcurrency: Number.isFinite(scheduler?.concurrency) ? scheduler.concurrency : null,
        hardwareMaxConcurrency: null, failSafe: true, code: 'hardware_evaluation_failed',
        reason: `hardware evaluation failed: ${lastHardwareError}`, reasonCodes: [], missingRequiredMetrics: [],
      };
      lastHardwareAdmission = { at: clock(), ...decision };
      recordAdmissionBlock('hardware', { code: decision.code, reason: decision.reason, cap: 0 });
      return decision;
    }
  }

  function watchdogAdmissionDecision(runId) {
    if (!watchdogAdmissionBlock) return { blocked: false, enabled: false };
    try { assertHealthy(); } catch (error) {
      return { blocked: false, enabled: true, error: error?.message ?? String(error) };
    }
    const state = watchdogState.runs?.[runId];
    const decision = state?.lastDecision;
    if (!decision || decision.action !== 'escalate') return { blocked: false, enabled: true };
    // Compare against the seq of the last *escalation event* (a transition),
    // not the seq of every repeated escalate decision: an owner
    // acknowledgement clears the escalation until watchdog escalates again.
    const recorded = enforcement.watchdogEscalations?.[runId];
    const escalationSeq = Number.isFinite(recorded?.seq)
      ? recorded.seq
      : (Number.isFinite(decision.seq) ? decision.seq : null);
    const ack = enforcement.watchdogAcks?.[runId];
    if (ack && Number.isFinite(ack.seq) && escalationSeq !== null && escalationSeq <= ack.seq) {
      return { blocked: false, enabled: true, acknowledged: true };
    }
    const blocked = {
      blocked: true, enabled: true, code: 'watchdog_escalated', runId,
      seq: escalationSeq,
      condition: decision.condition ?? null, reason: decision.reason ?? 'watchdog escalated this run',
      advisory: true,
    };
    recordAdmissionBlock('watchdog', { runId, code: blocked.code, reason: blocked.reason });
    return blocked;
  }

  function acknowledgeWatchdogEscalation(runId) {
    assertHealthy();
    if (typeof runId !== 'string' || !runId) throw new V7RuntimeError('v7/invalid-body', 'a prompt run id is required', 400);
    const state = watchdogState.runs?.[runId];
    const decision = state?.lastDecision;
    const recorded = enforcement.watchdogEscalations?.[runId];
    const seq = Number.isFinite(recorded?.seq)
      ? recorded.seq
      : (Number.isFinite(decision?.seq) ? decision.seq : 0);
    enforcement.watchdogAcks[runId] = { seq, at: clock(), acknowledgedBy: ownerUserId ?? 'owner' };
    persist();
    return { runId, acknowledgedSeq: seq, at: clock(), action: decision?.action ?? null, condition: decision?.condition ?? null };
  }

  function enforcementStatus() {
    assertHealthy();
    const at = clock();
    let schedulerInfo = null;
    if (scheduler) {
      try {
        const snapshot = typeof scheduler.snapshot === 'function' ? scheduler.snapshot() : null;
        schedulerInfo = {
          configuredConcurrency: scheduler.concurrency,
          effectiveConcurrency: snapshot ? snapshot.effectiveConcurrency : (scheduler.resource?.effectiveConcurrency ?? null),
          active: scheduler.active?.size ?? null,
          started: scheduler.started === true, stopping: scheduler.stopping === true,
          pollMs: scheduler.pollMs ?? null,
        };
      } catch { schedulerInfo = null; }
    }
    const records = Object.values(enforcement.promptReservations).filter(isRecord);
    let heldIds = [];
    try {
      heldIds = db.prepare("SELECT id FROM prompt_runs WHERE status = 'waiting' AND json_extract(COALESCE(metadata_json,'{}'), '$.v7BudgetHold') IS NOT NULL ORDER BY rowid ASC LIMIT 100").all().map((row) => row.id);
    } catch { heldIds = []; }
    const escalated = [];
    try {
      for (const run of Object.values(watchdogState.runs ?? {})) {
        if (run?.lastDecision?.action === 'escalate') {
          escalated.push({
            runId: run.runId, seq: run.lastDecision.seq ?? null,
            condition: run.lastDecision.condition ?? null, reason: run.lastDecision.reason ?? null,
            at: run.lastDecision.at ?? null,
          });
        }
      }
    } catch { /* diagnostics only */ }
    return {
      schema: V7_ENFORCEMENT_STATUS_SCHEMA,
      at, atIso: new Date(at).toISOString(),
      enabled: {
        hardware: hardwareEnforcement === true,
        budget: budgetEnforcement === true,
        watchdogAdmissionBlock: watchdogAdmissionBlock === true,
      },
      policy: {
        optIn: true, defaultOff: true, neverKills: true, neverReassigns: true,
        neverUnloadsModels: hardwareUnload !== true, neverChangesThermal: true, cloudFallback: 'disabled',
      },
      hardware: {
        enforcementEnabled: hardwareEnforcement === true,
        gate: lastHardwareAdmission,
        lastError: lastHardwareError,
        release: hardwareUnloadStatus(),
      },
      budget: {
        enforcementEnabled: budgetEnforcement === true,
        limitCount: ledger.listLimits().length,
        promptReservationCount: records.length,
        outstandingPromptReservations: records.filter((entry) => entry.status === 'reserved').map((entry) => ({
          runId: entry.runId, reservationId: entry.reservationId, createdAt: entry.createdAt ?? null,
          reserved: entry.reserved ?? null, source: entry.source ?? null, status: entry.status,
        })),
        recentPromptReservations: records.slice(-100).map((entry) => ({
          runId: entry.runId, reservationId: entry.reservationId, status: entry.status,
          createdAt: entry.createdAt ?? null, finalizedAt: entry.finalizedAt ?? null,
          source: entry.source ?? null, reserved: entry.reserved ?? null,
          outcome: entry.outcome ?? null, reconcileKind: entry.reconcileKind ?? null,
        })),
        lastGate: lastBudgetGate,
        budgetHeldPromptIds: heldIds,
        budgetHeldCount: heldIds.length,
      },
      watchdog: {
        admissionBlockEnabled: watchdogAdmissionBlock === true,
        advisoryOnly: true,
        escalated: escalated.slice(0, 50),
        escalationEvents: enforcement.watchdogEscalations ?? {},
        acknowledgements: enforcement.watchdogAcks ?? {},
      },
      scheduler: schedulerInfo,
    };
  }

  return {
    stateKey: V7_RUNTIME_STATE_KEY,
    ledger,
    get watchdogState() { return watchdogState; },
    get watchdogEvents() { return watchdogEvents; },
    get hardwareState() { return hardware; },
    budget,
    observeWatchdog,
    observePromptRun,
    observePromptOutcome,
    watchdogRecovery,
    notePromptStep,
    observeActivePromptRuns,
    watchdogStatus,
    evaluateHardware,
    setHardwareProfile,
    validateBudgetScope,
    status: runtimeStatus,
    persist,
    recordAdmissionBlock,
    reservePromptBudget,
    preflightPromptBudget,
    releasePromptBudget,
    finalizePromptBudget,
    sweepPromptBudgetHolds,
    hardwareAdmissionDecision,
    hardwareUnloadStatus,
    watchdogAdmissionDecision,
    acknowledgeWatchdogEscalation,
    enforcementStatus,
    get budgetEnforcement() { return budgetEnforcement === true; },
    get hardwareEnforcement() { return hardwareEnforcement === true; },
    get hardwareUnload() { return hardwareUnload === true; },
    get watchdogAdmissionBlock() { return watchdogAdmissionBlock === true; },
  };
}

export { BudgetLedgerError, HardwareIntelligenceError };

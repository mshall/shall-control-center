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
//   - It never dispatches, kills, cancels, reassigns workers, unloads models or
//     calls a provider/network. Watchdog decisions are advisory records only;
//     automatic observations always report `reassignAllowed: false` because no
//     real ownership fencing consumer exists yet.
//   - Budget reservations are the only spend gate it offers: callers must call
//     `reserveBudget()` BEFORE dispatch and reconcile/release afterwards. The
//     scheduler is NOT changed to enforce the ledger (no claim in this slice).
//   - Hardware limits are advisory outputs (maxConcurrency / admissions); the
//     scheduler is NOT changed to enforce them.
//   - Persistence is a single KV row written synchronously through one SQLite
//     connection. That serialises concurrent callers in one process (no await
//     between ledger check and commit). Cross-process writers are not locked.

import {
  BudgetLedger, createBudgetLedger, BudgetLedgerError,
  BUDGET_SCOPE_ID_KEYS,
} from '../../../packages/shall-product/src/budgetLedger.js';
import {
  createWatchdogState, applyWatchdogObservation, deserializeWatchdogState,
} from '../../../packages/shall-execute/src/runWatchdog.js';
import {
  evaluateHardwareIntelligence, HardwareIntelligenceError,
  HARDWARE_PROFILE_IDS,
} from '../../../packages/shall-product/src/hardwareIntelligence.js';

export const V7_RUNTIME_STATE_KEY = 'v7.runtime.state.v1';
export const V7_RUNTIME_STATE_SCHEMA = 'shall.v7Runtime.state.v1';
export const V7_RUNTIME_STATE_VERSION = 1;
export const V7_MAX_WATCHDOG_EVENTS = 500;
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
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new V7RuntimeError('v7/invalid-db', 'createV7Runtime requires the canonical SQLite store', 500);
  }
  const clock = () => toClockMs(now);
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
  };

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
    }
  }

  let lastWatchdogError = null;
  let lastHardwareError = null;

  const assertHealthy = () => {
    if (stateError) throw new V7RuntimeError('v7/state-unreadable', stateError, 503);
    if (!ledger || !watchdogState) throw new V7RuntimeError('v7/state-unreadable', 'V7 runtime state is unavailable', 503);
  };

  const persist = () => {
    if (stateError) return;
    const savedAt = new Date(clock()).toISOString();
    const nextDoc = {
      schema: V7_RUNTIME_STATE_SCHEMA,
      version: V7_RUNTIME_STATE_VERSION,
      savedAt,
      budgetLedger: ledger ? ledger.exportState() : null,
      watchdog: watchdogState,
      watchdogEvents,
      hardware,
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

  function evaluateHardware(requestedProfile) {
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
    const report = evaluateHardwareIntelligence(snapshot, {
      now: clock(),
      profile: chosen,
      ...(hardware.state ? { state: hardware.state } : {}),
      ...(isRecord(hardwareThresholds) ? { thresholds: hardwareThresholds } : {}),
    });
    hardware = { profile: chosen, state: report.state, evaluatedAt: report.evaluatedAt };
    persist();
    return {
      ...report,
      context: {
        source: 'hostResourceFacts+scheduler+models',
        jobs: Array.isArray(jobList) ? jobList.length : null,
        loadedModelsProvided: Array.isArray(modelList),
        lastError: lastHardwareError,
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
    return evaluateHardware(chosen);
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
      },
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
    notePromptStep,
    observeActivePromptRuns,
    watchdogStatus,
    evaluateHardware,
    setHardwareProfile,
    validateBudgetScope,
    status: runtimeStatus,
    persist,
  };
}

export { BudgetLedgerError, HardwareIntelligenceError };

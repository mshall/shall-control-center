// P0-GLOBAL-SWARM-ADMISSION runtime wiring (W794) — local-runtime glue for the
// authoritative admission/lease module in
// packages/shall-product/src/globalSwarmAdmission.js.
//
// This module is intentionally additive and local-only:
//   - createGlobalSwarmAdmissionRuntime builds the durable service on the
//     runtime's existing SQLite handle (the module creates its own lazy tables;
//     no migration and no new database are added);
//   - createPromptSwarmAdmissionGate builds the server-owned request for a
//     claimed prompt run (agentId / deviceId / role / priority / taskId) from
//     trusted DB facts only — caller metadata, prompt priority/role columns and
//     scheduler ctx fields are never trusted for admission identity;
//   - createNestedSwarmChildRequest / withNestedSwarmChildLease are the exported
//     helper for a future nested (child) agent spawn: the child request carries
//     its parent lease (and must match the parent's agent id); the admission
//     module derives depth server-side and counts the child toward the same cap;
//   - registerGlobalSwarmAdmissionRoutes exposes the owner-only read-only
//     status view and the owner-only revocation action through an explicit
//     server-side owner check (same pattern as W787 Local CI routes). Fencing
//     tokens and idempotency keys never leave the module through this surface.
//
// No network, credentials, provider, Kiorly or filesystem access happens here.

import {
  GlobalSwarmAdmissionError,
  createGlobalSwarmAdmission,
  withAdmittedSwarmLease,
} from '../../../packages/shall-product/src/globalSwarmAdmission.js';

export const GLOBAL_SWARM_ADMISSION_MODES = Object.freeze(['governed', 'compat']);
export const GLOBAL_SWARM_ADMISSION_MODE_ENV = 'SHALL_V7_GLOBAL_SWARM_ADMISSION_MODE';
export const GLOBAL_SWARM_ADMISSION_DEVICE_ENV = 'SHALL_V7_GLOBAL_SWARM_ADMISSION_DEVICE_ID';

// Founder ceiling: 8 active Vanthor agents INCLUDING the Lead Orchestrator.
// One of those seats is reserved for the Lead (priority 'lead'); the local
// runtime prompt workers are always priority 'normal', so at most 7 internal
// worker leases can be held concurrently unless a Lead lease is explicitly
// acquired. The explicit policy below overrides a stored workforce_settings
// policy for these four keys (other stored limits still apply).
export const GLOBAL_SWARM_ADMISSION_RUNTIME_POLICY = Object.freeze({
  maxGlobal: 8,
  hardMaxGlobal: 8,
  leadReserve: 1,
  reserveEligiblePriorities: Object.freeze(['lead']),
});

export const GLOBAL_SWARM_ADMISSION_RETRY_DEFAULTS = Object.freeze({
  baseDelayMs: 1000,
  maxDelayMs: 30000,
});

export const SWARM_ADMISSION_ROUTES = Object.freeze({
  status: '/api/v1/v7/swarm/admission/status',
  revoke: '/api/v1/v7/swarm/admission/leases/:leaseId/revoke',
});

function runtimeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve the runtime admission mode. Default is governed. Only the explicit
 * literal `compat` opts out for legacy tests (option or env).
 */
export function resolveGlobalSwarmAdmissionMode(value) {
  const raw = value === undefined || value === null
    ? (process.env[GLOBAL_SWARM_ADMISSION_MODE_ENV] ?? 'governed')
    : value;
  const mode = String(raw).trim().toLowerCase();
  if (!GLOBAL_SWARM_ADMISSION_MODES.includes(mode)) {
    throw runtimeError(
      'global_swarm_admission/invalid_mode',
      `global swarm admission mode must be one of ${GLOBAL_SWARM_ADMISSION_MODES.join(', ')}`,
    );
  }
  return mode;
}

/** Resolve the logical device id the local runtime reports to admission. */
export function resolveGlobalSwarmAdmissionDeviceId(value) {
  if (value !== undefined && value !== null) {
    if (typeof value !== 'string' || !value.trim()) {
      throw runtimeError('global_swarm_admission/invalid_device_id', 'global swarm admission deviceId must be a non-empty string');
    }
    return value.trim();
  }
  const fromEnv = process.env[GLOBAL_SWARM_ADMISSION_DEVICE_ENV];
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  return 'local-runtime';
}

function assertAdmissionService(service) {
  if (!service || typeof service.acquire !== 'function' || typeof service.release !== 'function') {
    throw runtimeError('global_swarm_admission/invalid_admission', 'a GlobalSwarmAdmission service with acquire()/release() is required');
  }
  return service;
}

/**
 * Lead-seat-aware view over one durable admission budget.
 *
 * The base module's `leadReserve` rule rejects non-reserve-eligible callers
 * once TOTAL active reaches maxGlobal - leadReserve. That still reserves the
 * seat, but when a Lead lease is already active it leaves the budget at
 * maxGlobal - 1 in practice (Lead + 6 workers at the default 8/1). The
 * founder's governed runtime instead needs: 7 normal worker seats are always
 * available, and a reserve-eligible Lead lease may use the 8th seat.
 *
 * This wrapper keeps the module's durable lease/token/audit implementation:
 *   1. try the primary (governed leadReserve) admission unchanged;
 *   2. only when that returns exactly `priority-reserve`, a reserve-eligible
 *      lease is ACTIVE, and total active is still below maxGlobal, retry the
 *      SAME request through an overflow view over the same DB with
 *      leadReserve=0 (which still enforces maxGlobal, unique agent, parent
 *      chain, depth, device limits, fencing and audit);
 *   3. both attempts run inside one BEGIN IMMEDIATE transaction so another
 *      connection cannot slip a lease in between the denial and the fallback.
 *
 * Result: normal (prompt worker) leases never exceed maxGlobal - leadReserve;
 * Lead can add its reserved seat, giving at most `maxGlobal` active leases
 * including Lead. Nothing is pre-empted and the absolute ceiling is unchanged.
 */
export function createLeadSeatAwareAdmission(primary, overflowAdmission, db) {
  if (!primary || typeof primary.acquire !== 'function' || typeof primary.status !== 'function') {
    throw runtimeError('global_swarm_admission/invalid_admission', 'a primary admission service with acquire()/status() is required');
  }
  if (!overflowAdmission || typeof overflowAdmission.acquire !== 'function') {
    throw runtimeError('global_swarm_admission/invalid_admission', 'an overflow admission service with acquire() is required');
  }
  const runAcquire = (input) => {
    const first = primary.acquire(input);
    if (!first || first.admitted === true || first.reasonCode !== 'priority-reserve') return first;
    const snapshot = primary.status();
    const maxGlobal = Number(snapshot?.capacity?.maxGlobal);
    if (!Number.isInteger(maxGlobal) || Number(snapshot?.activeCount ?? 0) >= maxGlobal) return first;
    // Reserve-eligible means Lead for the runtime's default policy
    // (reserveEligiblePriorities: ['lead']); status counts only active leases.
    if (!(Number(snapshot?.capacity?.reserveEligibleActive ?? 0) > 0)) return first;
    return overflowAdmission.acquire(input);
  };
  const acquire = (input) => {
    if (!db || typeof db.exec !== 'function' || db.isTransaction === true) return runAcquire(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = runAcquire(input);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* the original error wins */ }
      throw error;
    }
  };
  const view = { schema: primary.schema, policy: primary.policy, acquire };
  for (const name of ['renew', 'release', 'revoke', 'verifyLease', 'sweepExpired', 'status', 'inventory', 'getLease', 'listAuditEvents', 'auditCounts', 'getPolicy']) {
    if (typeof primary[name] === 'function') view[name] = (...args) => primary[name](...args);
  }
  return Object.freeze(view);
}

/**
 * Build the durable GlobalSwarmAdmission service for createApp.
 *
 * mode defaults to governed. `options` are passed to createGlobalSwarmAdmission
 * after the runtime's governed defaults, so tests may only narrow limits
 * (e.g. { maxGlobal: 3 }) without any HTTP input. `admission` / `factory` are
 * explicit server-side injection seams for tests.
 */
export function createGlobalSwarmAdmissionRuntime({
  db, mode = undefined, options = null, deviceId = undefined, admission = null, factory = null,
} = {}) {
  const resolvedMode = resolveGlobalSwarmAdmissionMode(mode);
  const resolvedDeviceId = resolveGlobalSwarmAdmissionDeviceId(deviceId);
  if (options !== null && options !== undefined && !isPlainObject(options)) {
    throw runtimeError('global_swarm_admission/invalid_options', 'globalSwarmAdmissionOptions must be an object when supplied');
  }
  const defaults = {
    ...GLOBAL_SWARM_ADMISSION_RUNTIME_POLICY,
    reserveEligiblePriorities: [...GLOBAL_SWARM_ADMISSION_RUNTIME_POLICY.reserveEligiblePriorities],
    ...(options ?? {}),
  };
  let service;
  if (admission !== null && admission !== undefined) {
    service = assertAdmissionService(admission);
  } else if (typeof factory === 'function') {
    service = assertAdmissionService(factory({ db, mode: resolvedMode, defaults, deviceId: resolvedDeviceId }));
  } else {
    const primary = createGlobalSwarmAdmission({ db, ...defaults });
    const reserve = Number(defaults.leadReserve ?? 0);
    service = reserve > 0 && db && typeof db.exec === 'function'
      ? createLeadSeatAwareAdmission(primary, createGlobalSwarmAdmission({ db, ...defaults, leadReserve: 0 }), db)
      : primary;
  }
  return Object.freeze({
    mode: resolvedMode,
    deviceId: resolvedDeviceId,
    admission: service,
    defaults: Object.freeze({ ...defaults }),
  });
}

/**
 * Build the fenced admission request for one scheduler-claimed prompt run.
 * Uses ONLY trusted server-owned values: the persisted prompt id, its
 * persisted work_item_id (taskId), the number of attempts the scheduler
 * already incremented, and the server-configured device id. Role is always
 * `worker` and priority is always `normal`; run.priority, run.role,
 * run.requested_role and metadata_json NEVER influence admission identity.
 */
export function buildPromptRunSwarmAdmissionRequest(run, { deviceId, parentLeaseId = null } = {}) {
  const id = typeof run?.id === 'string' ? run.id.trim() : '';
  if (!id) throw runtimeError('global_swarm_admission/invalid_run', 'a claimed prompt run id is required');
  const device = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!device) throw runtimeError('global_swarm_admission/invalid_device_id', 'a server-owned device id is required');
  const attempts = Number(run.attempts ?? 0) || 0;
  const taskId = typeof run.work_item_id === 'string' && run.work_item_id.trim() ? run.work_item_id.trim() : null;
  const parent = typeof parentLeaseId === 'string' && parentLeaseId.trim() ? parentLeaseId.trim() : null;
  return {
    agentId: `prompt-run:${id}`,
    deviceId: device,
    role: 'worker',
    priority: 'normal',
    taskId,
    // A fresh key per scheduler attempt: the admission module keeps an
    // idempotency key for the lifetime of its row, so a retry must not reuse it.
    idempotencyKey: `prompt-dispatch:${id}:${attempts}`,
    ...(parent ? { parentLeaseId: parent } : {}),
  };
}

/** Bounded exponential retry delay derived from the scheduler attempt count. */
export function swarmAdmissionRetryDelayMs(attempts, { baseDelayMs, maxDelayMs } = {}) {
  const base = Number.isInteger(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : GLOBAL_SWARM_ADMISSION_RETRY_DEFAULTS.baseDelayMs;
  const max = Number.isInteger(maxDelayMs) && maxDelayMs >= base ? maxDelayMs : Math.max(base, GLOBAL_SWARM_ADMISSION_RETRY_DEFAULTS.maxDelayMs);
  const n = Number(attempts);
  const exponent = Number.isFinite(n) ? Math.min(30, Math.max(0, Math.floor(n) - 1)) : 0;
  const delay = Math.floor(base * (2 ** exponent));
  return Math.max(base, Math.min(max, delay));
}

/**
 * Build the gate object injected into createGoalPromptWorker as
 * `env.swarmAdmission`. Optional parentLeaseIdForRun / deferRetry are trusted
 * server-side closures supplied by the composition root, never request data.
 */
export function createPromptSwarmAdmissionGate({
  admission, deviceId = undefined, parentLeaseIdForRun = null, ttlMs = null, renewEveryMs = null,
  retry = null, deferRetry = null,
} = {}) {
  const service = assertAdmissionService(admission);
  if (typeof service.renew !== 'function') {
    throw runtimeError('global_swarm_admission/invalid_admission', 'the admission service must expose renew() for fenced lease renewal');
  }
  const resolvedDeviceId = resolveGlobalSwarmAdmissionDeviceId(deviceId);
  if (parentLeaseIdForRun !== null && typeof parentLeaseIdForRun !== 'function') {
    throw runtimeError('global_swarm_admission/invalid_parent_resolver', 'parentLeaseIdForRun must be a server-side function or null');
  }
  const baseDelayMs = retry?.baseDelayMs ?? GLOBAL_SWARM_ADMISSION_RETRY_DEFAULTS.baseDelayMs;
  const maxDelayMs = retry?.maxDelayMs ?? GLOBAL_SWARM_ADMISSION_RETRY_DEFAULTS.maxDelayMs;
  if (!Number.isInteger(baseDelayMs) || baseDelayMs < 1 || !Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw runtimeError('global_swarm_admission/invalid_retry', 'retry delays must be positive integers with maxDelayMs >= baseDelayMs');
  }
  if (ttlMs !== null && (!Number.isInteger(ttlMs) || ttlMs < 1)) {
    throw runtimeError('global_swarm_admission/invalid_ttl', 'ttlMs must be a positive integer when supplied');
  }
  const policy = typeof service.getPolicy === 'function' ? service.getPolicy() : null;
  const effectiveTtl = ttlMs ?? (Number.isInteger(Number(policy?.defaultTtlMs)) ? Number(policy.defaultTtlMs) : 120000);
  const resolvedRenewEveryMs = renewEveryMs === null
    ? Math.max(1, Math.floor(effectiveTtl / 3))
    : renewEveryMs;
  if (!Number.isInteger(resolvedRenewEveryMs) || resolvedRenewEveryMs < 1) {
    throw runtimeError('global_swarm_admission/invalid_renew_interval', 'renewEveryMs must be a positive integer when supplied');
  }
  if (resolvedRenewEveryMs >= effectiveTtl && ttlMs !== null) {
    // With a caller-chosen TTL the renewal interval must actually precede expiry.
    throw runtimeError('global_swarm_admission/invalid_renew_interval', 'renewEveryMs must be smaller than ttlMs');
  }
  return Object.freeze({
    admission: service,
    deviceId: resolvedDeviceId,
    ttlMs: ttlMs ?? null,
    renewEveryMs: resolvedRenewEveryMs,
    retry: Object.freeze({ baseDelayMs, maxDelayMs }),
    retryDelayMs(attempts) { return swarmAdmissionRetryDelayMs(attempts, { baseDelayMs, maxDelayMs }); },
    deferRetry(run, delayMs) {
      if (typeof deferRetry !== 'function') return false;
      return deferRetry(run, delayMs);
    },
    requestForRun(run) {
      let parentLeaseId = null;
      if (typeof parentLeaseIdForRun === 'function') {
        parentLeaseId = parentLeaseIdForRun(run);
        if (parentLeaseId !== undefined && parentLeaseId !== null && typeof parentLeaseId !== 'string') {
          throw runtimeError('global_swarm_admission/invalid_parent_lease', 'parentLeaseIdForRun must return a lease id string or null');
        }
      }
      return buildPromptRunSwarmAdmissionRequest(run, { deviceId: resolvedDeviceId, parentLeaseId });
    },
    // W799: a scheduler RE-CLAIM (attempts > 1) of the same prompt run can
    // inherit an admission lease still marked active by the crashed previous
    // attempt. See reclaimOrphanedPromptSwarmLease below.
    reclaimOrphanedLease(run, request, decision) {
      return reclaimOrphanedPromptSwarmLease({
        admission: service, request, decision, attempts: Number(run?.attempts ?? 0) || 0,
      });
    },
  });
}

/**
 * W799 crash-restart reconciliation for one prompt run.
 *
 * A process can die after acquiring the durable W794 admission lease and before
 * its `finally` releases it. The scheduler then re-claims the expired run for
 * the next attempt (attempts is incremented by the claim) and the worker asks
 * for a fresh lease with the new attempt's idempotency key. The old lease is
 * still `active` (default TTL 120s) and owns the unique active-agent slot, so
 * acquire answers `duplicate` and the recovered run cannot dispatch until the
 * TTL lapses. Waiting out the TTL is not acceptable recovery latency.
 *
 * The scheduler's new claim is the ownership hand-off: only that re-claim
 * (attempts > 1) may reclaim the same agent's still-active lease. Reclamation is
 * a real revocation followed by a fresh acquire — never an idempotent replay:
 *   - the old lease becomes terminal (`revoked`), so its fencing token can no
 *     longer renew/release/verify and an old process cannot keep holding it;
 *   - the new lease gets a new leaseId and a fresh monotonic fencing token;
 *   - capacity is still enforced by the normal acquire path (the slot is
 *     released by the revoke and must be re-won), so the cap is never bypassed.
 * Anything that is not exactly this same-run duplicate (wrong agent, inactive
 * lease, attempt 1, another denial reason) is left untouched and returns null,
 * so a live holder cannot be displaced by an unrelated caller.
 *
 * Returns null when not applicable, otherwise { reclaimed: true, revokedLeaseId,
 * decision } where decision is the fresh acquire result (which may still deny
 * for capacity/other reasons).
 */
export function reclaimOrphanedPromptSwarmLease({ admission, request, decision, attempts } = {}) {
  if (!admission || typeof admission.acquire !== 'function'
      || typeof admission.revoke !== 'function' || typeof admission.getLease !== 'function') return null;
  const attempt = Number(attempts ?? 0) || 0;
  if (!Number.isInteger(attempt) || attempt <= 1) return null;
  if (!decision || decision.admitted === true || decision.reasonCode !== 'duplicate') return null;
  if (!isPlainObject(request) || typeof request.agentId !== 'string' || !request.agentId.trim()) return null;
  const activeLeaseId = decision.details?.activeLeaseId;
  if (typeof activeLeaseId !== 'string' || !activeLeaseId.trim()) return null;
  let existing;
  try { existing = admission.getLease(activeLeaseId); } catch { return null; }
  if (!existing || existing.state !== 'active') return null;
  // The duplicate must be this exact prompt run's own agent lease (and the
  // same server-owned device/role/priority) — never another agent's lease.
  if (existing.agentId !== request.agentId) return null;
  if (existing.deviceId !== request.deviceId) return null;
  if (existing.role !== (request.role ?? 'worker')) return null;
  if (existing.priority !== (request.priority ?? 'normal')) return null;
  let revoked;
  try {
    revoked = admission.revoke(activeLeaseId, { reason: `prompt-reclaimed-attempt-${attempt}` });
  } catch { return null; }
  if (!revoked || revoked.revoked !== true) return null;
  let next = null;
  try { next = admission.acquire(request); } catch { next = null; }
  return { reclaimed: true, revokedLeaseId: activeLeaseId, decision: next };
}

function assertParentLease(parentLease) {
  if (!isPlainObject(parentLease)
      || typeof parentLease.leaseId !== 'string' || !parentLease.leaseId.trim()
      || typeof parentLease.agentId !== 'string' || !parentLease.agentId.trim()
      || !Number.isSafeInteger(parentLease.fencingToken) || parentLease.fencingToken < 1) {
    throw runtimeError(
      'global_swarm_admission/invalid_parent_lease',
      'a nested child needs the active parent lease handle (leaseId, agentId, fencingToken)',
    );
  }
  return parentLease;
}

/**
 * Build a child acquire request from the parent lease handle. The child must
 * carry the parent's lease id; depth is derived server-side by the admission
 * module from that parent row (never accepted from the request), and the
 * parent agent id is recorded by the module from its own parent lease row.
 */
export function createNestedSwarmChildRequest(parentLease, request = {}) {
  assertParentLease(parentLease);
  if (!isPlainObject(request)) throw runtimeError('global_swarm_admission/invalid_request', 'the child admission request must be an object');
  if (Object.prototype.hasOwnProperty.call(request, 'depth')) {
    throw runtimeError('global_swarm_admission/invalid_request', 'depth is server-derived and cannot be supplied for a child lease');
  }
  if (request.parentLeaseId !== undefined && request.parentLeaseId !== null && request.parentLeaseId !== parentLease.leaseId) {
    throw runtimeError('global_swarm_admission/invalid_parent_lease', 'the child request parentLeaseId does not match the parent lease handle');
  }
  if (request.parentId !== undefined && request.parentId !== null) {
    throw runtimeError('global_swarm_admission/invalid_request', 'parentId is server-derived from the parent lease row and cannot be supplied');
  }
  return { ...request, parentLeaseId: parentLease.leaseId };
}

/**
 * Spawn a nested child under an active parent lease: acquire the child (with
 * its parent lease id, so it counts toward the same cap and depth), run, and
 * release the child in every outcome. The admission module re-checks the
 * parent chain and rejects missing/expired/revoked parents.
 */
export async function withNestedSwarmChildLease(admission, parentLease, request, run) {
  const service = assertAdmissionService(admission);
  if (typeof service.acquire !== 'function') throw runtimeError('global_swarm_admission/invalid_admission', 'admission.acquire is required');
  if (typeof run !== 'function') throw runtimeError('global_swarm_admission/invalid_request', 'run must be a function');
  const childRequest = createNestedSwarmChildRequest(parentLease, request);
  return withAdmittedSwarmLease(service, childRequest, async (childLease) => {
    if (childLease && (childLease.parentLeaseId !== parentLease.leaseId || childLease.parentId !== parentLease.agentId)) {
      throw runtimeError('global_swarm_admission/parent_mismatch', 'the admitted child lease is not linked to the supplied parent lease');
    }
    return run(childLease);
  });
}

const SAFE_LEASE_FIELDS = Object.freeze([
  'leaseId', 'agentId', 'ownerId', 'deviceId', 'role', 'priority', 'product', 'project',
  'parentLeaseId', 'parentId', 'taskId', 'depth', 'state', 'createdAt', 'heartbeatAt',
  'expiresAt', 'updatedAt', 'endedAt', 'endReason',
]);

/** Allow-list copy of a lease view — fencingToken/idempotency/fingerprint never leave. */
export function sanitizeSwarmAdmissionLease(lease) {
  if (!isPlainObject(lease)) return null;
  const safe = {};
  for (const key of SAFE_LEASE_FIELDS) {
    if (lease[key] !== undefined) safe[key] = lease[key];
  }
  return safe;
}

function fixedErrorResponse(c, status, code, error) {
  return c.json({ error, code }, status);
}

/**
 * Register the owner-only swarm admission routes.
 *
 * Actor identity comes ONLY from the verified session (`authContext`); the
 * legacy no-auth local mode uses the server-bound bootstrap owner, never
 * request data. The central auth gate already answers 401 for signed-out
 * callers when auth is configured and 403 for signed-in non-owners; these
 * handlers re-check the owner principal as defence in depth (same pattern as
 * registerLocalCIEvidenceRoutes).
 */
export function registerGlobalSwarmAdmissionRoutes(app, deps = {}) {
  const { admission, mode = 'governed', isInstanceOwner, ownerUserId, authGateEnabled = null } = deps;
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function') {
    throw new TypeError('registerGlobalSwarmAdmissionRoutes requires a Hono app');
  }
  assertAdmissionService(admission);
  if (typeof admission.status !== 'function' || typeof admission.revoke !== 'function') {
    throw new TypeError('registerGlobalSwarmAdmissionRoutes requires admission.status() and admission.revoke()');
  }
  if (typeof isInstanceOwner !== 'function') throw new TypeError('registerGlobalSwarmAdmissionRoutes requires isInstanceOwner');

  const actorForRequest = (c) => {
    const authContext = c.get('authContext') ?? null;
    const gateEnabled = typeof authGateEnabled === 'function' ? authGateEnabled() === true : Boolean(authContext);
    if (gateEnabled && authContext === null) return { error: 'authRequired' };
    if (authContext !== null && isInstanceOwner(authContext) !== true) return { error: 'ownerOnly' };
    const userId = authContext?.principal?.userId;
    if (typeof userId === 'string' && userId.trim()) return { actor: { userId: userId.trim() } };
    // Legacy single-owner local mode (auth not configured): the server-bound
    // bootstrap owner is the actor — never a request-supplied identity.
    if (typeof ownerUserId === 'string' && ownerUserId.trim()) return { actor: { userId: ownerUserId.trim() } };
    return { error: 'ownerOnly' };
  };

  const requireOwner = (c) => {
    const resolved = actorForRequest(c);
    if (resolved.error === 'authRequired') {
      return { response: fixedErrorResponse(c, 401, 'auth/not-signed-in', 'authentication is required') };
    }
    if (resolved.error || !resolved.actor) {
      return {
        response: fixedErrorResponse(
          c, 403, 'authz/route-not-wired', 'global swarm admission is restricted to the instance owner',
        ),
      };
    }
    return { actor: resolved.actor };
  };

  const readRevokeReason = async (c) => {
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > 2048) {
      return { status: 413, code: 'swarm_admission/body_too_large', error: 'the revoke request body exceeds the limit' };
    }
    const raw = await c.req.text().catch(() => '');
    if (!raw.trim()) return { reason: null };
    if (Buffer.byteLength(raw, 'utf8') > 2048) {
      return { status: 413, code: 'swarm_admission/body_too_large', error: 'the revoke request body exceeds the limit' };
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      return { status: 400, code: 'swarm_admission/invalid_json', error: 'the revoke request body is not valid JSON' };
    }
    if (!isPlainObject(parsed)) {
      return { status: 400, code: 'swarm_admission/invalid_body', error: 'a JSON object body is required' };
    }
    for (const key of Object.keys(parsed)) {
      if (key !== 'reason') {
        return { status: 400, code: 'swarm_admission/unknown_field', error: 'the revoke request contains unsupported fields' };
      }
    }
    if (parsed.reason === undefined || parsed.reason === null) return { reason: null };
    if (typeof parsed.reason !== 'string' || !parsed.reason.trim() || parsed.reason.length > 200
        // eslint-disable-next-line no-control-regex
        || /[\u0000-\u001f\u007f]/.test(parsed.reason)) {
      return { status: 400, code: 'swarm_admission/invalid_reason', error: 'reason must be a short printable string' };
    }
    return { reason: parsed.reason.trim() };
  };

  // GET /api/v1/v7/swarm/admission/status — read-only, token-free snapshot.
  app.get(SWARM_ADMISSION_ROUTES.status, (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    const query = c.req.query();
    if (Object.keys(query).length > 0) {
      return fixedErrorResponse(c, 400, 'swarm_admission/invalid_query', 'the swarm admission status route accepts no query parameters');
    }
    try {
      const snapshot = admission.status();
      return c.json({ ok: true, mode, enforced: mode === 'governed', ...snapshot });
    } catch (error) {
      return fixedErrorResponse(c, 500, 'swarm_admission/status_failed', 'the swarm admission status could not be read');
    }
  });

  // POST /api/v1/v7/swarm/admission/leases/:leaseId/revoke — owner admin action.
  // Revocation deliberately does not need the fencing token (it removes the
  // holder's authority); the response never echoes a token or idempotency key.
  app.post(SWARM_ADMISSION_ROUTES.revoke, async (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    const leaseId = c.req.param('leaseId');
    if (typeof leaseId !== 'string' || !leaseId.trim() || leaseId.length > 200) {
      return fixedErrorResponse(c, 400, 'swarm_admission/invalid_lease_id', 'leaseId is invalid');
    }
    const parsed = await readRevokeReason(c);
    if (parsed.error) return fixedErrorResponse(c, parsed.status, parsed.code, parsed.error);
    try {
      const result = admission.revoke(leaseId, parsed.reason ? { reason: parsed.reason } : undefined);
      if (result?.ok === true && result.revoked === true) {
        return c.json({
          ok: true,
          mode,
          revoked: true,
          idempotent: result.idempotent === true,
          lease: sanitizeSwarmAdmissionLease(result.lease),
          cascaded: Array.isArray(result.cascaded) ? result.cascaded.length : 0,
        });
      }
      if (result?.reasonCode === 'not-found') {
        return fixedErrorResponse(c, 404, 'swarm_admission/not-found', 'swarm admission lease was not found');
      }
      const reasonCode = typeof result?.reasonCode === 'string' ? result.reasonCode : 'not-revoked';
      return c.json({
        ok: false,
        mode,
        code: `swarm_admission/${reasonCode}`,
        error: 'swarm admission lease could not be revoked',
        lease: sanitizeSwarmAdmissionLease(result?.lease),
      }, 409);
    } catch (error) {
      if (error instanceof GlobalSwarmAdmissionError) {
        if (String(error.code).endsWith('invalid-input')) {
          return fixedErrorResponse(c, 400, 'swarm_admission/invalid_input', 'the revoke request was rejected');
        }
        if (String(error.code).endsWith('not-found')) {
          return fixedErrorResponse(c, 404, 'swarm_admission/not-found', 'swarm admission lease was not found');
        }
      }
      return fixedErrorResponse(c, 500, 'swarm_admission/revoke_failed', 'the swarm admission lease could not be revoked');
    }
  });

  return { routes: SWARM_ADMISSION_ROUTES, mode };
}

// localModelWorkerBroker.js — deterministic worker-slot queue/lease broker for
// one shared, already-admitted local model.
//
// Scope
// -----
// This module sits *below* the existing admission planners and never replaces
// them:
//   - localAIResourceScheduler.planLocalAIAdmission decides whether a device
//     may run local AI work at all.
//   - localModelConcurrencyPolicy.planLocalModelConcurrency decides how many
//     worker slots one already-loaded shared model may use right now and
//     exposes `slotsAllowed`, `blocked`, `blocker` and `queue.maxQueueDepth`.
// The caller copies those values into `queue` here. The broker starts nothing,
// stops nothing, loads nothing, opens no socket and reads no ambient state.
// It is a pure deterministic projection from a caller-supplied work snapshot
// to start/continue/defer/complete decisions with monotonic fencing tokens.
//
// Pure and deterministic
// ----------------------
// - No dependencies at all (no module graph, no built-ins).
// - `now` is explicit caller input (finite epoch milliseconds).
// - No ambient clock, randomness, timers, filesystem, network or process APIs.
// - Every returned object and array is deeply frozen. Inputs are never
//   mutated, so already-frozen inputs are accepted.
// - Slot, job, lease and event arrays are canonically sorted before use, so
//   shuffling semantically independent inputs yields the same JSON report.
//
// Caller contract (summary)
// -------------------------
//   planLocalModelWorkerBroker({
//     now,                 // finite epoch-ms number (required)
//     slots: [{ id, modelId, qualityTier, qualifiedTaskClasses, status,
//               deviceId? }], // status: idle|busy|draining|offline
//     queue: { slotsAllowed, blocked?, blocker?, maxQueueDepth? },
//     jobs: [{ id, taskClass, priority, submittedAt | submitedAt,
//              dependencies?, requiredTier, idempotencyKey, attempts,
//              maxAttempts, owner?, modelId?, deviceId? }],
//     leases: [{ leaseId, jobId, slotId, fencingToken, expiresAt, attempt }],
//     events: { completions?, heartbeats?, cancellations? },
//     completed: [{ jobId, idempotencyKey?, completedAt?, attempt? }],
//     state,               // previous report.state (optional round-trip)
//     policy               // broker tunables, may only tighten the planner
//   })
//
// - `queue.slotsAllowed` comes from the concurrency planner. A blocked planner,
//   a missing/invalid admission or slotsAllowed 0 means ZERO starts and ZERO
//   renewals. The broker only tightens with policy.maxSlots (hard ceiling 4,
//   the highest level measured on Device B in w818), never raises it.
// - `queue.blocker` may be the planner's blocker object `{reasonCode, detail}`;
//   its reasonCode is preserved as `upstreamReasonCode` on deferred decisions.
// - Jobs are pending work. `attempts` is the number of attempts already
//   consumed; the next started attempt is `attempts + 1`. `maxAttempts` is the
//   absolute attempt ceiling. A job may be in `jobs` while it has a live
//   lease; then it is reported as `continue`.
// - A lease is a live claim over one slot for one job. `expiresAt` is an
//   absolute epoch-ms deadline, expired when `now >= expiresAt` (exact boundary
//   is expired). `attempt` is the attempt number the lease was issued for.
// - `events.completions`: [{ jobId, leaseId, fencingToken, attempt,
//   outcome: 'succeeded' | 'failed' }]; a completion is accepted only from the
//   currently live lease with matching leaseId, jobId, fencingToken and
//   attempt. Anything else (already expired, already completed, stale token)
//   is rejected with an explicit reason and never writes completed state.
// - `events.heartbeats`: [{ leaseId, jobId, fencingToken, attempt, ttlMs? }]
//   renew only a live lease at `now < expiresAt`; the new deadline is
//   `now + ttlMs` (default policy.leaseTtlMs) and must strictly extend the
//   current deadline and stay within policy.maxLeaseTtlMs.
// - `events.cancellations`: jobId strings or `{ jobId }`. Cancelling a job
//   revokes its live lease and blocks all future attempts.
// - `completed` records are deduplicated by jobId and merged with
//   `state.completed`; completed idempotency keys suppress later jobs with the
//   same key. `state` also carries the fencing-token watermark per job and the
//   terminal cancelled/deadlettered job ids. Pass `report.state` back as
//   `state` on the next call to keep tokens monotonic across ticks.
//
// Scheduling order (all deterministic):
//   1. effectivePriority descending = priority + min(maxAgingBoost,
//      floor(waitedMs / agingIntervalMs) * agingBoost). waitedMs is
//      max(0, now - submittedAt). starved = waitedMs >= starvationThresholdMs.
//   2. when policy.fairShareAcrossOwners is true, the owner with fewer live +
//      newly assigned leases goes first at equal effectivePriority (least
//      active owner fair share); default false gives plain FIFO below.
//   3. submittedAt ascending (FIFO), then job id ascending.
// Eligibility is fail-closed: malformed jobs/slots/leases/events are rejected
// with explicit reason codes and never consume a slot. Incompatible task
// classes, insufficient quality tiers, model/device mismatches, unmet or
// cyclic dependencies, active/completed idempotency keys and duplicate
// idempotency keys never start. There is exactly one live lease per slot and
// at most one live lease per job.
//
// Backpressure: after eligible jobs are ranked and as many as possible are
// assigned, remaining eligible waiters beyond maxQueueDepth receive
// defer_backpressure / queue_depth_exceeded instead of defer_capacity_busy.
//
// Reports are advisory plans only: no process was spawned or observed, no
// request was sent, no model was loaded or evicted, and no measured speedup is
// claimed. `spawnsWorkers`, `performsActions` and `measuredSpeedup` are
// explicit report fields in addition to `boundaries` and `claims`.

export const LOCAL_MODEL_WORKER_BROKER_VERSION = 1;
export const LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT = 'shall-local-model-worker-broker-plan';
export const LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION = 1;
export const LOCAL_MODEL_WORKER_BROKER_STATE_VERSION = 1;

// Mirrors the concurrency planner's closed vocabulary without a dependency.
export const LOCAL_MODEL_WORKER_BROKER_TASK_CLASSES = Object.freeze([
  'repo_summary',
  'docs_prep',
  'review_prep',
  'structured_extraction',
  'codegen',
  'tool_driving',
]);

export const LOCAL_MODEL_WORKER_BROKER_QUALITY_TIERS = Object.freeze(['low', 'standard', 'high']);

export const LOCAL_MODEL_WORKER_BROKER_SLOT_STATUSES = Object.freeze(['idle', 'busy', 'draining', 'offline']);

export const LOCAL_MODEL_WORKER_BROKER_REASON_CODES = Object.freeze({
  START: 'start_on_worker_slot',
  CONTINUE: 'continue_active_lease',
  LEASE_RENEWED: 'lease_renewed',
  DEFER_ADMISSION_BLOCKED: 'defer_blocked_by_planner',
  DEFER_SLOTS_ALLOWED_ZERO: 'defer_slots_allowed_zero',
  DEFER_NO_VALID_SLOT: 'defer_no_valid_slot',
  DEFER_CAPACITY_BUSY: 'defer_capacity_busy',
  DEFER_SLOT_UNAVAILABLE: 'defer_slot_unavailable',
  DEFER_BACKPRESSURE: 'defer_backpressure',
  DEFER_DEPENDENCY_UNMET: 'defer_dependency_unmet',
  DEFER_DEPENDENCY_CYCLE: 'defer_dependency_cycle',
  DEFER_TASK_CLASS: 'defer_task_class_not_qualified',
  DEFER_TIER: 'defer_quality_tier_insufficient',
  DEFER_MODEL_MISMATCH: 'defer_model_mismatch',
  DEFER_DEVICE_MISMATCH: 'defer_device_mismatch',
  DEFER_IDEMPOTENCY_ACTIVE: 'defer_idempotency_active',
  DEFER_IDEMPOTENCY_COMPLETED: 'defer_idempotency_completed',
  DEFER_IDEMPOTENCY_DUPLICATE: 'defer_duplicate_idempotency_key',
  DEFER_LEASE_CONFLICT: 'defer_lease_conflict',
  REJECT_INVALID_JOB: 'reject_invalid_job',
  REJECT_DUPLICATE_JOB_ID: 'reject_duplicate_job_id',
  REJECT_INVALID_SLOT: 'reject_invalid_slot',
  REJECT_DUPLICATE_SLOT_ID: 'reject_duplicate_slot_id',
  LEASE_EXPIRED_RECLAIMED: 'lease_expired_reclaimed',
  LEASE_CANCELLED: 'lease_cancelled_job',
  LEASE_REJECTED: 'lease_rejected',
  LEASE_CONFLICT: 'lease_conflict',
  RENEWAL_REJECTED_INVALID: 'renewal_rejected_invalid_heartbeat',
  RENEWAL_REJECTED_EXPIRED: 'renewal_rejected_lease_expired',
  RENEWAL_REJECTED_TOKEN: 'renewal_rejected_stale_fencing_token',
  RENEWAL_REJECTED_JOB: 'renewal_rejected_job_mismatch',
  RENEWAL_REJECTED_ATTEMPT: 'renewal_rejected_attempt_mismatch',
  RENEWAL_REJECTED_UNAVAILABLE: 'renewal_rejected_slot_unavailable',
  RENEWAL_REJECTED_CAPACITY: 'renewal_rejected_capacity',
  RENEWAL_REJECTED_TTL: 'renewal_rejected_ttl_out_of_range',
  RENEWAL_REJECTED_NOT_EXTENDING: 'renewal_rejected_not_extending',
  RENEWAL_REJECTED_UNKNOWN_LEASE: 'renewal_rejected_unknown_lease',
  RENEWAL_REJECTED_INACTIVE: 'renewal_rejected_lease_inactive',
  COMPLETION_ACCEPTED: 'completion_accepted',
  COMPLETION_ACCEPTED_FAILED: 'completion_accepted_failed',
  COMPLETION_REJECTED_INVALID: 'completion_rejected_invalid_event',
  COMPLETION_REJECTED_STALE: 'completion_rejected_stale_fencing',
  COMPLETION_REJECTED_ATTEMPT: 'completion_rejected_attempt_mismatch',
  COMPLETION_REJECTED_UNKNOWN_LEASE: 'completion_rejected_unknown_lease',
  COMPLETION_REJECTED_UNKNOWN_JOB: 'completion_rejected_unknown_job',
  COMPLETION_REJECTED_CANCELLED: 'completion_rejected_job_cancelled',
  COMPLETION_REJECTED_DUPLICATE: 'completion_rejected_duplicate',
  COMPLETION_REJECTED_DEADLETTER: 'completion_rejected_job_deadlettered',
  RETRY_AFTER_FAILURE: 'retry_after_failed_attempt',
  RETRY_AFTER_EXPIRY: 'retry_after_lease_expired',
  DEADLETTER_MAX_ATTEMPTS: 'deadletter_max_attempts',
  JOB_CANCELLED: 'job_cancelled',
  JOB_ALREADY_COMPLETED: 'job_already_completed',
  JOB_ALREADY_CANCELLED: 'job_already_cancelled',
  JOB_ALREADY_DEADLETTERED: 'job_already_deadlettered',
  CANCELLATION_ALREADY_COMPLETED: 'cancellation_ignored_job_already_completed',
  CANCELLATION_ALREADY_CANCELLED: 'cancellation_already_cancelled',
  CANCELLATION_ALREADY_DEADLETTERED: 'cancellation_ignored_job_already_deadlettered',
  CANCELLATION_UNKNOWN_JOB: 'cancellation_unknown_job',
});

const RC = LOCAL_MODEL_WORKER_BROKER_REASON_CODES;

export const LOCAL_MODEL_WORKER_BROKER_POLICY = deepFreeze({
  maxSlots: 4,
  maxQueueDepth: 16,
  agingIntervalMs: 60000,
  agingBoost: 10,
  maxAgingBoost: 100,
  starvationThresholdMs: 300000,
  leaseTtlMs: 30000,
  maxLeaseTtlMs: 600000,
  fairShareAcrossOwners: false,
});

const POLICY_KEYS = Object.freeze(Object.keys(LOCAL_MODEL_WORKER_BROKER_POLICY));

const TIER_INDEX = Object.freeze({ low: 0, standard: 1, high: 2 });
const TASK_CLASS_SET = new Set(LOCAL_MODEL_WORKER_BROKER_TASK_CLASSES);
const TIER_SET = new Set(LOCAL_MODEL_WORKER_BROKER_QUALITY_TIERS);
const SLOT_STATUS_SET = new Set(LOCAL_MODEL_WORKER_BROKER_SLOT_STATUSES);

export const LOCAL_MODEL_WORKER_BROKER_EVIDENCE = Object.freeze({
  source: 'reports/evidence/device-b-local-ai-r235/run-evidence.json',
  task: 'DEVICE-B-LOCAL-AI-CONCURRENCY',
  testedSafeMaxConcurrent: 4,
  note: 'Hard ceiling only; this module measures nothing and claims no speedup.',
});

export class LocalModelWorkerBrokerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalModelWorkerBrokerError';
    this.code = code;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}
function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
function compareNullableStrings(a, b) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}
function sortedUniqueStrings(list) {
  return [...new Set(list)].sort(compareStrings);
}
function uniqueSortedByJson(list, comparator) {
  const seen = new Set();
  const out = [];
  for (const item of [...list].sort(comparator)) {
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function resolveLocalModelWorkerBrokerPolicy(overrides) {
  if (overrides === undefined || overrides === null) return LOCAL_MODEL_WORKER_BROKER_POLICY;
  if (!isRecord(overrides)) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'policy must be a plain object');
  }
  for (const key of Object.keys(overrides)) {
    if (!POLICY_KEYS.includes(key)) {
      throw new LocalModelWorkerBrokerError('invalid_policy', `unknown policy key: ${key}`);
    }
  }
  const merged = { ...LOCAL_MODEL_WORKER_BROKER_POLICY, ...overrides };
  if (!Number.isInteger(merged.maxSlots) || merged.maxSlots < 0 || merged.maxSlots > 4) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'maxSlots must be an integer from 0 to 4');
  }
  if (!isNonNegativeInteger(merged.maxQueueDepth) || merged.maxQueueDepth > 10000) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'maxQueueDepth must be an integer from 0 to 10000');
  }
  if (!isFiniteNumber(merged.agingIntervalMs) || merged.agingIntervalMs <= 0) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'agingIntervalMs must be a positive finite number');
  }
  if (!isNonNegativeInteger(merged.agingBoost) || merged.agingBoost > 1000000) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'agingBoost must be a non-negative integer');
  }
  if (!isNonNegativeInteger(merged.maxAgingBoost) || merged.maxAgingBoost > 1000000) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'maxAgingBoost must be a non-negative integer');
  }
  if (!isFiniteNumber(merged.starvationThresholdMs) || merged.starvationThresholdMs < 0) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'starvationThresholdMs must be a non-negative finite number');
  }
  if (!isFiniteNumber(merged.leaseTtlMs) || merged.leaseTtlMs <= 0) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'leaseTtlMs must be a positive finite number');
  }
  if (!isFiniteNumber(merged.maxLeaseTtlMs) || merged.maxLeaseTtlMs < merged.leaseTtlMs) {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'maxLeaseTtlMs must be finite and at least leaseTtlMs');
  }
  if (typeof merged.fairShareAcrossOwners !== 'boolean') {
    throw new LocalModelWorkerBrokerError('invalid_policy', 'fairShareAcrossOwners must be a boolean');
  }
  return deepFreeze(merged);
}

function normalizeState(raw) {
  const empty = { fencingTokenByJob: {}, completed: [], cancelledJobIds: [], deadletteredJobIds: [] };
  if (raw === undefined || raw === null) return empty;
  if (!isRecord(raw)) throw new LocalModelWorkerBrokerError('invalid_state', 'state must be an object');
  if (raw.version !== undefined && raw.version !== LOCAL_MODEL_WORKER_BROKER_STATE_VERSION) {
    throw new LocalModelWorkerBrokerError('invalid_state', 'unsupported state.version');
  }
  const fencingTokenByJob = {};
  if (raw.fencingTokenByJob !== undefined) {
    if (!isRecord(raw.fencingTokenByJob)) {
      throw new LocalModelWorkerBrokerError('invalid_state', 'state.fencingTokenByJob must be an object');
    }
    for (const [jobId, token] of Object.entries(raw.fencingTokenByJob)) {
      if (jobId === '' || !isNonNegativeInteger(token)) {
        throw new LocalModelWorkerBrokerError('invalid_state', 'state.fencingTokenByJob entries must be non-negative integers');
      }
      fencingTokenByJob[jobId] = token;
    }
  }
  const completed = [];
  if (raw.completed !== undefined) {
    if (!Array.isArray(raw.completed)) throw new LocalModelWorkerBrokerError('invalid_state', 'state.completed must be an array');
    for (const rec of raw.completed) {
      if (!isRecord(rec) || typeof rec.jobId !== 'string' || rec.jobId === '') {
        throw new LocalModelWorkerBrokerError('invalid_state', 'state.completed entries need a non-empty jobId');
      }
      const idempotencyKey = rec.idempotencyKey === undefined || rec.idempotencyKey === null ? null : rec.idempotencyKey;
      if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || idempotencyKey === '')) {
        throw new LocalModelWorkerBrokerError('invalid_state', 'state.completed.idempotencyKey must be a non-empty string or null');
      }
      const completedAt = rec.completedAt === undefined || rec.completedAt === null ? null : rec.completedAt;
      if (completedAt !== null && !isFiniteNumber(completedAt)) {
        throw new LocalModelWorkerBrokerError('invalid_state', 'state.completed.completedAt must be finite or null');
      }
      const attempt = rec.attempt === undefined || rec.attempt === null ? null : rec.attempt;
      if (attempt !== null && !isPositiveInteger(attempt)) {
        throw new LocalModelWorkerBrokerError('invalid_state', 'state.completed.attempt must be a positive integer or null');
      }
      completed.push({ jobId: rec.jobId, idempotencyKey, completedAt, attempt });
    }
  }
  const idArray = (value, name) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v === '')) {
      throw new LocalModelWorkerBrokerError('invalid_state', `state.${name} must be an array of non-empty strings`);
    }
    return sortedUniqueStrings(value);
  };
  return {
    fencingTokenByJob,
    completed,
    cancelledJobIds: idArray(raw.cancelledJobIds, 'cancelledJobIds'),
    deadletteredJobIds: idArray(raw.deadletteredJobIds, 'deadletteredJobIds'),
  };
}

function readCompletedInput(raw) {
  if (raw === undefined || raw === null) return { records: [], invalid: 0 };
  if (!Array.isArray(raw)) throw new LocalModelWorkerBrokerError('invalid_input', 'completed must be an array');
  const records = [];
  let invalid = 0;
  for (const entry of raw) {
    if (typeof entry === 'string' && entry !== '') {
      records.push({ jobId: entry, idempotencyKey: null, completedAt: null, attempt: null });
      continue;
    }
    if (!isRecord(entry) || typeof entry.jobId !== 'string' || entry.jobId === '') {
      invalid += 1;
      continue;
    }
    const idempotencyKey = entry.idempotencyKey === undefined || entry.idempotencyKey === null ? null : entry.idempotencyKey;
    const completedAt = entry.completedAt === undefined || entry.completedAt === null ? null : entry.completedAt;
    const attempt = entry.attempt === undefined || entry.attempt === null ? null : entry.attempt;
    if (
      (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || idempotencyKey === '')) ||
      (completedAt !== null && !isFiniteNumber(completedAt)) ||
      (attempt !== null && !isPositiveInteger(attempt))
    ) {
      invalid += 1;
      continue;
    }
    records.push({ jobId: entry.jobId, idempotencyKey, completedAt, attempt });
  }
  return { records, invalid };
}

function completedRecordRank(rec) {
  // Deterministic "most informative / newest" choice when the same jobId is
  // reported more than once. Non-null completedAt, then attempt, then key.
  return [rec.completedAt === null ? -Infinity : rec.completedAt, rec.attempt === null ? -1 : rec.attempt, rec.idempotencyKey === null ? '' : rec.idempotencyKey];
}
function isBetterCompletedRecord(candidate, current) {
  if (current === undefined) return true;
  const a = completedRecordRank(candidate);
  const b = completedRecordRank(current);
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === b[i]) continue;
    return a[i] > b[i];
  }
  return false;
}
function mergeCompletedRecords(stateCompleted, inputCompleted, completedThisTick) {
  const allRecords = [...stateCompleted, ...inputCompleted, ...completedThisTick];
  const allKeys = new Set();
  for (const rec of allRecords) if (rec.idempotencyKey !== null) allKeys.add(rec.idempotencyKey);
  const canonicalByJob = new Map();
  for (const rec of allRecords) {
    if (isBetterCompletedRecord(rec, canonicalByJob.get(rec.jobId))) canonicalByJob.set(rec.jobId, rec);
  }
  const completed = [...canonicalByJob.values()].sort((a, b) => compareStrings(a.jobId, b.jobId));
  return { completed, allKeys };
}

function parseSlot(raw) {
  if (!isRecord(raw)) return { ok: false, slotId: null, detail: 'slot_record_not_object' };
  const slotId = typeof raw.id === 'string' && raw.id !== '' ? raw.id : null;
  if (slotId === null) return { ok: false, slotId: null, detail: 'slot_id_missing_or_invalid' };
  if (typeof raw.modelId !== 'string' || raw.modelId === '') return { ok: false, slotId, detail: 'slot_modelId_invalid' };
  if (raw.deviceId !== undefined && raw.deviceId !== null && (typeof raw.deviceId !== 'string' || raw.deviceId === '')) {
    return { ok: false, slotId, detail: 'slot_deviceId_invalid' };
  }
  if (typeof raw.qualityTier !== 'string' || !TIER_SET.has(raw.qualityTier)) {
    return { ok: false, slotId, detail: 'slot_qualityTier_invalid' };
  }
  if (!Array.isArray(raw.qualifiedTaskClasses)) {
    return { ok: false, slotId, detail: 'slot_qualifiedTaskClasses_invalid' };
  }
  for (const taskClass of raw.qualifiedTaskClasses) {
    if (typeof taskClass !== 'string' || !TASK_CLASS_SET.has(taskClass)) {
      return { ok: false, slotId, detail: 'slot_qualifiedTaskClasses_unknown_class' };
    }
  }
  if (typeof raw.status !== 'string' || !SLOT_STATUS_SET.has(raw.status)) {
    return { ok: false, slotId, detail: 'slot_status_invalid' };
  }
  return {
    ok: true,
    slotId,
    slot: {
      id: slotId,
      modelId: raw.modelId,
      deviceId: raw.deviceId === undefined || raw.deviceId === null ? null : raw.deviceId,
      qualityTier: raw.qualityTier,
      qualifiedTaskClasses: sortedUniqueStrings(raw.qualifiedTaskClasses),
      status: raw.status,
    },
  };
}

function parseJob(raw, now) {
  if (!isRecord(raw)) return { ok: false, jobId: null, detail: 'job_record_not_object' };
  if (typeof raw.id !== 'string' || raw.id === '') return { ok: false, jobId: null, detail: 'job_id_missing_or_invalid' };
  const jobId = raw.id;
  if (typeof raw.taskClass !== 'string' || raw.taskClass === '') return { ok: false, jobId, detail: 'taskClass_missing' };
  if (!TASK_CLASS_SET.has(raw.taskClass)) return { ok: false, jobId, detail: 'unknown_taskClass' };
  if (!Number.isInteger(raw.priority) || Math.abs(raw.priority) > 1000000) {
    return { ok: false, jobId, detail: 'priority_invalid' };
  }
  const hasSubmittedAt = raw.submittedAt !== undefined;
  const hasSubmitedAt = raw.submitedAt !== undefined;
  if (hasSubmittedAt && hasSubmitedAt && raw.submittedAt !== raw.submitedAt) {
    return { ok: false, jobId, detail: 'submittedAt_alias_conflict' };
  }
  const submittedAt = hasSubmittedAt ? raw.submittedAt : raw.submitedAt;
  if (!isFiniteNumber(submittedAt)) return { ok: false, jobId, detail: 'submittedAt_missing_or_invalid' };
  if (submittedAt > now) return { ok: false, jobId, detail: 'submittedAt_in_future' };
  let dependencies = [];
  if (raw.dependencies !== undefined) {
    if (!Array.isArray(raw.dependencies)) return { ok: false, jobId, detail: 'dependencies_invalid' };
    for (const dep of raw.dependencies) {
      if (typeof dep !== 'string' || dep === '') return { ok: false, jobId, detail: 'dependency_id_invalid' };
    }
    dependencies = sortedUniqueStrings(raw.dependencies);
  }
  if (typeof raw.requiredTier !== 'string' || !TIER_SET.has(raw.requiredTier)) {
    return { ok: false, jobId, detail: 'requiredTier_invalid' };
  }
  if (typeof raw.idempotencyKey !== 'string' || raw.idempotencyKey === '') {
    return { ok: false, jobId, detail: 'idempotencyKey_missing_or_invalid' };
  }
  if (!isNonNegativeInteger(raw.attempts)) return { ok: false, jobId, detail: 'attempts_invalid' };
  if (!isPositiveInteger(raw.maxAttempts)) return { ok: false, jobId, detail: 'maxAttempts_invalid' };
  if (raw.attempts > raw.maxAttempts) return { ok: false, jobId, detail: 'attempts_exceed_maxAttempts' };
  if (raw.owner !== undefined && raw.owner !== null && (typeof raw.owner !== 'string' || raw.owner === '')) {
    return { ok: false, jobId, detail: 'owner_invalid' };
  }
  if (raw.modelId !== undefined && raw.modelId !== null && (typeof raw.modelId !== 'string' || raw.modelId === '')) {
    return { ok: false, jobId, detail: 'job_modelId_invalid' };
  }
  if (raw.deviceId !== undefined && raw.deviceId !== null && (typeof raw.deviceId !== 'string' || raw.deviceId === '')) {
    return { ok: false, jobId, detail: 'job_deviceId_invalid' };
  }
  return {
    ok: true,
    jobId,
    job: {
      id: jobId,
      taskClass: raw.taskClass,
      priority: raw.priority,
      submittedAt,
      dependencies,
      requiredTier: raw.requiredTier,
      idempotencyKey: raw.idempotencyKey,
      attempts: raw.attempts,
      maxAttempts: raw.maxAttempts,
      owner: raw.owner === undefined || raw.owner === null ? null : raw.owner,
      modelId: raw.modelId === undefined || raw.modelId === null ? null : raw.modelId,
      deviceId: raw.deviceId === undefined || raw.deviceId === null ? null : raw.deviceId,
    },
  };
}

function parseLeaseFields(raw, stateFencingTokenByJob, jobsById, slotsById) {
  if (!isRecord(raw)) return { ok: false, detail: 'lease_record_not_object' };
  if (typeof raw.leaseId !== 'string' || raw.leaseId === '') return { ok: false, detail: 'leaseId_missing_or_invalid' };
  const base = { leaseId: raw.leaseId, jobId: typeof raw.jobId === 'string' ? raw.jobId : null, slotId: typeof raw.slotId === 'string' ? raw.slotId : null };
  if (typeof raw.jobId !== 'string' || raw.jobId === '') return { ok: false, ...base, detail: 'lease_jobId_invalid' };
  if (typeof raw.slotId !== 'string' || raw.slotId === '') return { ok: false, ...base, detail: 'lease_slotId_invalid' };
  if (!isPositiveInteger(raw.fencingToken)) return { ok: false, ...base, detail: 'lease_fencingToken_invalid' };
  if (!isFiniteNumber(raw.expiresAt)) return { ok: false, ...base, detail: 'lease_expiresAt_invalid' };
  if (!isPositiveInteger(raw.attempt)) return { ok: false, ...base, detail: 'lease_attempt_invalid' };
  const job = jobsById.get(raw.jobId);
  if (job === undefined) return { ok: false, ...base, detail: 'lease_unknown_job' };
  if (!slotsById.has(raw.slotId)) return { ok: false, ...base, detail: 'lease_unknown_slot' };
  if ((stateFencingTokenByJob[raw.jobId] ?? 0) > raw.fencingToken) {
    return { ok: false, ...base, detail: 'lease_fencing_token_below_state_watermark' };
  }
  if (raw.attempt > job.maxAttempts) return { ok: false, ...base, detail: 'lease_attempt_exceeds_maxAttempts' };
  return {
    ok: true,
    lease: {
      leaseId: raw.leaseId,
      jobId: raw.jobId,
      slotId: raw.slotId,
      fencingToken: raw.fencingToken,
      expiresAt: raw.expiresAt,
      attempt: raw.attempt,
    },
  };
}

function parseCompletionEvent(raw) {
  if (!isRecord(raw)) return { ok: false, detail: 'completion_record_not_object' };
  const partial = {
    jobId: typeof raw.jobId === 'string' ? raw.jobId : null,
    leaseId: typeof raw.leaseId === 'string' ? raw.leaseId : null,
    fencingToken: isFiniteNumber(raw.fencingToken) ? raw.fencingToken : null,
    attempt: isFiniteNumber(raw.attempt) ? raw.attempt : null,
    outcome: typeof raw.outcome === 'string' ? raw.outcome : null,
  };
  if (typeof raw.jobId !== 'string' || raw.jobId === '') return { ok: false, ...partial, detail: 'completion_jobId_invalid' };
  if (typeof raw.leaseId !== 'string' || raw.leaseId === '') return { ok: false, ...partial, detail: 'completion_leaseId_invalid' };
  if (!isPositiveInteger(raw.fencingToken)) return { ok: false, ...partial, detail: 'completion_fencingToken_invalid' };
  if (!isPositiveInteger(raw.attempt)) return { ok: false, ...partial, detail: 'completion_attempt_invalid' };
  if (raw.outcome !== 'succeeded' && raw.outcome !== 'failed') return { ok: false, ...partial, detail: 'completion_outcome_invalid' };
  return { ok: true, event: { jobId: raw.jobId, leaseId: raw.leaseId, fencingToken: raw.fencingToken, attempt: raw.attempt, outcome: raw.outcome } };
}

function parseHeartbeat(raw) {
  if (!isRecord(raw)) return { ok: false, detail: 'heartbeat_record_not_object' };
  const partial = {
    leaseId: typeof raw.leaseId === 'string' ? raw.leaseId : null,
    jobId: typeof raw.jobId === 'string' ? raw.jobId : null,
    fencingToken: isFiniteNumber(raw.fencingToken) ? raw.fencingToken : null,
    attempt: isFiniteNumber(raw.attempt) ? raw.attempt : null,
    ttlMs: isFiniteNumber(raw.ttlMs) ? raw.ttlMs : null,
  };
  if (typeof raw.leaseId !== 'string' || raw.leaseId === '') return { ok: false, ...partial, detail: 'heartbeat_leaseId_invalid' };
  if (typeof raw.jobId !== 'string' || raw.jobId === '') return { ok: false, ...partial, detail: 'heartbeat_jobId_invalid' };
  if (!isPositiveInteger(raw.fencingToken)) return { ok: false, ...partial, detail: 'heartbeat_fencingToken_invalid' };
  if (!isPositiveInteger(raw.attempt)) return { ok: false, ...partial, detail: 'heartbeat_attempt_invalid' };
  if (raw.ttlMs !== undefined) {
    if (!isFiniteNumber(raw.ttlMs) || raw.ttlMs <= 0) return { ok: false, ...partial, detail: 'heartbeat_ttlMs_invalid' };
  }
  return {
    ok: true,
    heartbeat: {
      leaseId: raw.leaseId,
      jobId: raw.jobId,
      fencingToken: raw.fencingToken,
      attempt: raw.attempt,
      ttlMs: raw.ttlMs === undefined ? null : raw.ttlMs,
    },
  };
}

function readAdmission(rawQueue, policy) {
  if (!isRecord(rawQueue)) {
    return {
      provided: false,
      requestedSlotsAllowed: null,
      effectiveSlotsAllowed: 0,
      blockedByPlanner: true,
      reasonCode: RC.DEFER_ADMISSION_BLOCKED,
      detail: 'queue_admission_missing_or_invalid',
      upstreamReasonCode: null,
    };
  }
  let upstreamReasonCode = null;
  let blockerDetail = null;
  let blockedByPlanner = rawQueue.blocked === true;
  if (rawQueue.blocker !== undefined && rawQueue.blocker !== null) {
    blockedByPlanner = true;
    if (typeof rawQueue.blocker === 'string') upstreamReasonCode = rawQueue.blocker;
    else if (isRecord(rawQueue.blocker)) {
      if (typeof rawQueue.blocker.reasonCode === 'string') upstreamReasonCode = rawQueue.blocker.reasonCode;
      if (typeof rawQueue.blocker.detail === 'string') blockerDetail = rawQueue.blocker.detail;
    }
  }
  const requested = rawQueue.slotsAllowed;
  if (!isNonNegativeInteger(requested)) {
    return {
      provided: true,
      requestedSlotsAllowed: null,
      effectiveSlotsAllowed: 0,
      blockedByPlanner: true,
      reasonCode: RC.DEFER_ADMISSION_BLOCKED,
      detail: 'slotsAllowed_missing_or_invalid',
      upstreamReasonCode,
    };
  }
  if (blockedByPlanner) {
    return {
      provided: true,
      requestedSlotsAllowed: requested,
      effectiveSlotsAllowed: 0,
      blockedByPlanner: true,
      reasonCode: RC.DEFER_ADMISSION_BLOCKED,
      detail: blockerDetail === null ? 'blocked_by_planner' : blockerDetail,
      upstreamReasonCode,
    };
  }
  if (requested === 0) {
    return {
      provided: true,
      requestedSlotsAllowed: 0,
      effectiveSlotsAllowed: 0,
      blockedByPlanner: false,
      reasonCode: RC.DEFER_SLOTS_ALLOWED_ZERO,
      detail: 'slotsAllowed_zero',
      upstreamReasonCode: null,
    };
  }
  const effective = Math.min(requested, policy.maxSlots);
  if (effective <= 0) {
    return {
      provided: true,
      requestedSlotsAllowed: requested,
      effectiveSlotsAllowed: 0,
      blockedByPlanner: false,
      reasonCode: RC.DEFER_SLOTS_ALLOWED_ZERO,
      detail: 'maxSlots_policy_zero',
      upstreamReasonCode: null,
    };
  }
  return {
    provided: true,
    requestedSlotsAllowed: requested,
    effectiveSlotsAllowed: effective,
    blockedByPlanner: false,
    reasonCode: null,
    detail: null,
    upstreamReasonCode: null,
  };
}

function agingFor(job, now, policy) {
  const waitedMs = Math.max(0, now - job.submittedAt);
  const steps = Math.floor(waitedMs / policy.agingIntervalMs);
  const agingBoost = Math.min(policy.maxAgingBoost, steps * policy.agingBoost);
  return {
    waitedMs,
    agingBoost,
    effectivePriority: job.priority + agingBoost,
    starved: waitedMs >= policy.starvationThresholdMs,
  };
}

function compatibilityFor(job, validSlots) {
  if (validSlots.length === 0) return { compatible: [], reasonCode: RC.DEFER_NO_VALID_SLOT };
  const compatible = [];
  let closestFailures = null;
  let closestFailureCount = Infinity;
  for (const slot of validSlots) {
    const failures = [];
    if (!slot.qualifiedTaskClasses.includes(job.taskClass)) failures.push(RC.DEFER_TASK_CLASS);
    if (TIER_INDEX[slot.qualityTier] < TIER_INDEX[job.requiredTier]) failures.push(RC.DEFER_TIER);
    if (job.modelId !== null && job.modelId !== slot.modelId) failures.push(RC.DEFER_MODEL_MISMATCH);
    if (job.deviceId !== null && job.deviceId !== slot.deviceId) failures.push(RC.DEFER_DEVICE_MISMATCH);
    if (failures.length === 0) compatible.push(slot);
    else if (failures.length < closestFailureCount) {
      closestFailureCount = failures.length;
      closestFailures = failures;
    }
  }
  if (compatible.length > 0) return { compatible, reasonCode: null };
  return { compatible: [], reasonCode: closestFailures === null ? RC.DEFER_NO_VALID_SLOT : closestFailures[0] };
}

function dependencyCycleNodes(candidateIds, jobsById, completedJobIds) {
  const candidateSet = new Set(candidateIds);
  const color = new Map();
  const stack = [];
  const inCycle = new Set();
  const visit = (id) => {
    color.set(id, 1);
    stack.push(id);
    const job = jobsById.get(id);
    for (const dep of job.dependencies) {
      if (completedJobIds.has(dep)) continue;
      if (!candidateSet.has(dep)) continue;
      const c = color.get(dep) ?? 0;
      if (c === 0) visit(dep);
      else if (c === 1) {
        const idx = stack.indexOf(dep);
        if (idx !== -1) for (let i = idx; i < stack.length; i += 1) inCycle.add(stack[i]);
      }
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const id of [...candidateIds].sort(compareStrings)) {
    if ((color.get(id) ?? 0) === 0) visit(id);
  }
  return inCycle;
}

function compareDecision(a, b) {
  return compareNullableStrings(a.jobId, b.jobId);
}
function compareLeaseRejection(a, b) {
  return (
    compareNullableStrings(a.leaseId, b.leaseId) ||
    compareNullableStrings(a.jobId, b.jobId) ||
    compareStrings(a.slotId ?? '', b.slotId ?? '') ||
    compareStrings(a.reasonCode, b.reasonCode) ||
    compareStrings(a.detail ?? '', b.detail ?? '') ||
    (a.fencingToken ?? 0) - (b.fencingToken ?? 0) ||
    (a.attempt ?? 0) - (b.attempt ?? 0)
  );
}
function compareEventRejection(a, b) {
  return (
    compareNullableStrings(a.jobId, b.jobId) ||
    compareNullableStrings(a.leaseId, b.leaseId) ||
    compareStrings(a.reasonCode, b.reasonCode) ||
    compareStrings(a.detail ?? '', b.detail ?? '') ||
    (a.fencingToken ?? 0) - (b.fencingToken ?? 0) ||
    (a.attempt ?? 0) - (b.attempt ?? 0) ||
    (a.ttlMs ?? 0) - (b.ttlMs ?? 0) ||
    compareStrings(a.outcome ?? '', b.outcome ?? '')
  );
}

export function planLocalModelWorkerBroker(input = {}) {
  if (!isRecord(input)) {
    throw new LocalModelWorkerBrokerError('invalid_input', 'planLocalModelWorkerBroker expects an object');
  }
  const now = input.now;
  if (!isFiniteNumber(now)) {
    throw new LocalModelWorkerBrokerError('invalid_clock', 'now must be a finite epoch-millisecond number (injected clock)');
  }
  const policy = resolveLocalModelWorkerBrokerPolicy(input.policy);

  const rawSlots = input.slots === undefined ? [] : input.slots;
  const rawJobs = input.jobs === undefined ? [] : input.jobs;
  const rawLeases = input.leases === undefined ? [] : input.leases;
  if (!Array.isArray(rawSlots)) throw new LocalModelWorkerBrokerError('invalid_input', 'slots must be an array');
  if (!Array.isArray(rawJobs)) throw new LocalModelWorkerBrokerError('invalid_input', 'jobs must be an array');
  if (!Array.isArray(rawLeases)) throw new LocalModelWorkerBrokerError('invalid_input', 'leases must be an array');

  const rawEvents = input.events === undefined || input.events === null ? {} : input.events;
  if (!isRecord(rawEvents)) throw new LocalModelWorkerBrokerError('invalid_input', 'events must be an object');
  const rawCompletions = rawEvents.completions === undefined ? [] : rawEvents.completions;
  const rawHeartbeats = rawEvents.heartbeats === undefined ? [] : rawEvents.heartbeats;
  const rawCancellations = rawEvents.cancellations === undefined ? [] : rawEvents.cancellations;
  if (!Array.isArray(rawCompletions)) throw new LocalModelWorkerBrokerError('invalid_input', 'events.completions must be an array');
  if (!Array.isArray(rawHeartbeats)) throw new LocalModelWorkerBrokerError('invalid_input', 'events.heartbeats must be an array');
  if (!Array.isArray(rawCancellations)) throw new LocalModelWorkerBrokerError('invalid_input', 'events.cancellations must be an array');

  const state = normalizeState(input.state);
  const completedInput = readCompletedInput(input.completed);
  const admissionBase = readAdmission(input.queue, policy);

  // --- Slots: fail-closed validation, duplicate ids invalidate every claimant.
  const rejectedSlots = [];
  const slotGroups = new Map();
  for (const raw of rawSlots) {
    const candidateId = isRecord(raw) && typeof raw.id === 'string' && raw.id !== '' ? raw.id : null;
    if (candidateId === null) {
      rejectedSlots.push({ slotId: null, reasonCode: RC.REJECT_INVALID_SLOT, detail: isRecord(raw) ? 'slot_id_missing_or_invalid' : 'slot_record_not_object' });
      continue;
    }
    const group = slotGroups.get(candidateId);
    if (group === undefined) slotGroups.set(candidateId, [raw]);
    else group.push(raw);
  }
  const validSlots = [];
  const slotsById = new Map();
  for (const slotId of [...slotGroups.keys()].sort(compareStrings)) {
    const group = slotGroups.get(slotId);
    if (group.length > 1) {
      rejectedSlots.push({ slotId, reasonCode: RC.REJECT_DUPLICATE_SLOT_ID, detail: `duplicate_slot_id_count:${group.length}` });
      continue;
    }
    const parsed = parseSlot(group[0]);
    if (!parsed.ok) {
      rejectedSlots.push({ slotId, reasonCode: RC.REJECT_INVALID_SLOT, detail: parsed.detail });
      continue;
    }
    validSlots.push(parsed.slot);
    slotsById.set(slotId, parsed.slot);
  }
  const rejectedSlotsUnique = uniqueSortedByJson(
    rejectedSlots,
    (a, b) => compareNullableStrings(a.slotId, b.slotId) || compareStrings(a.reasonCode, b.reasonCode) || compareStrings(a.detail, b.detail),
  );

  // --- Jobs: group by id first so duplicate ids reject every claimant.
  const jobGroups = new Map();
  const anonymousInvalidJobs = new Map();
  for (const raw of rawJobs) {
    const id = isRecord(raw) && typeof raw.id === 'string' && raw.id !== '' ? raw.id : null;
    if (id === null) {
      const detail = !isRecord(raw) ? 'job_record_not_object' : (typeof raw.id === 'string' ? 'job_id_empty' : 'job_id_missing');
      anonymousInvalidJobs.set(detail, (anonymousInvalidJobs.get(detail) ?? 0) + 1);
      continue;
    }
    const group = jobGroups.get(id);
    if (group === undefined) jobGroups.set(id, [raw]);
    else group.push(raw);
  }
  const validJobs = [];
  const jobsById = new Map();
  const preDecisions = [];
  const invalidJobEntries = [...anonymousInvalidJobs.entries()]
    .map(([detail, count]) => ({ reasonCode: RC.REJECT_INVALID_JOB, detail, count }))
    .sort((a, b) => compareStrings(a.detail, b.detail));
  for (const id of [...jobGroups.keys()].sort(compareStrings)) {
    const group = jobGroups.get(id);
    if (group.length > 1) {
      preDecisions.push({ jobId: id, outcome: 'reject', reasonCode: RC.REJECT_DUPLICATE_JOB_ID, detail: `duplicate_job_id_count:${group.length}` });
      continue;
    }
    const parsed = parseJob(group[0], now);
    if (!parsed.ok) {
      preDecisions.push({ jobId: id, outcome: 'reject', reasonCode: RC.REJECT_INVALID_JOB, detail: parsed.detail });
      continue;
    }
    validJobs.push(parsed.job);
    jobsById.set(id, parsed.job);
  }
  validJobs.sort((a, b) => compareStrings(a.id, b.id));

  // --- Leases: group by leaseId, reject malformed/duplicate/conflicting ones.
  const rejectedLeases = [];
  const leaseGroups = new Map();
  for (const raw of rawLeases) {
    if (!isRecord(raw) || typeof raw.leaseId !== 'string' || raw.leaseId === '') {
      rejectedLeases.push({
        leaseId: isRecord(raw) && typeof raw.leaseId === 'string' ? raw.leaseId : null,
        jobId: isRecord(raw) && typeof raw.jobId === 'string' ? raw.jobId : null,
        slotId: isRecord(raw) && typeof raw.slotId === 'string' ? raw.slotId : null,
        reasonCode: RC.LEASE_REJECTED,
        detail: !isRecord(raw) ? 'lease_record_not_object' : 'leaseId_missing_or_invalid',
      });
      continue;
    }
    const group = leaseGroups.get(raw.leaseId);
    if (group === undefined) leaseGroups.set(raw.leaseId, [raw]);
    else group.push(raw);
  }
  const provisionalLeases = [];
  const blockedByInvalidLeaseJobIds = new Set();
  for (const leaseId of [...leaseGroups.keys()].sort(compareStrings)) {
    const group = leaseGroups.get(leaseId);
    if (group.length > 1) {
      rejectedLeases.push({ leaseId, jobId: null, slotId: null, reasonCode: RC.LEASE_REJECTED, detail: `duplicate_lease_id_count:${group.length}` });
      for (const raw of group) {
        if (isRecord(raw) && typeof raw.jobId === 'string' && raw.jobId !== '' && jobsById.has(raw.jobId)) {
          blockedByInvalidLeaseJobIds.add(raw.jobId);
        }
      }
      continue;
    }
    const parsed = parseLeaseFields(group[0], state.fencingTokenByJob, jobsById, slotsById);
    if (!parsed.ok) {
      rejectedLeases.push({
        leaseId,
        jobId: parsed.jobId ?? null,
        slotId: parsed.slotId ?? null,
        reasonCode: RC.LEASE_REJECTED,
        detail: parsed.detail,
      });
      continue;
    }
    // A lease must not claim a job that the round-tripped state already marks terminal.
    const jobId = parsed.lease.jobId;
    const stateCompleted = state.completed.some((rec) => rec.jobId === jobId);
    if (stateCompleted || state.cancelledJobIds.includes(jobId) || state.deadletteredJobIds.includes(jobId)) {
      rejectedLeases.push({
        leaseId,
        jobId,
        slotId: parsed.lease.slotId,
        reasonCode: RC.LEASE_REJECTED,
        detail: 'lease_for_terminal_job_in_state',
      });
      continue;
    }
    provisionalLeases.push(parsed.lease);
  }
  // One live lease per job and per slot: any group of two or more is invalid.
  const provisionalByJob = new Map();
  const provisionalBySlot = new Map();
  for (const lease of provisionalLeases) {
    if (!provisionalByJob.has(lease.jobId)) provisionalByJob.set(lease.jobId, []);
    provisionalByJob.get(lease.jobId).push(lease);
    if (!provisionalBySlot.has(lease.slotId)) provisionalBySlot.set(lease.slotId, []);
    provisionalBySlot.get(lease.slotId).push(lease);
  }
  const conflictedJobIds = new Set();
  const conflictedSlotIds = new Set();
  const conflictedLeaseIds = new Set();
  for (const [jobId, leases] of provisionalByJob) {
    if (leases.length > 1) {
      conflictedJobIds.add(jobId);
      for (const lease of leases) conflictedLeaseIds.add(lease.leaseId);
    }
  }
  for (const [slotId, leases] of provisionalBySlot) {
    if (leases.length > 1) {
      conflictedSlotIds.add(slotId);
      for (const lease of leases) conflictedLeaseIds.add(lease.leaseId);
    }
  }
  const validLeases = [];
  for (const lease of provisionalLeases) {
    if (conflictedLeaseIds.has(lease.leaseId)) {
      const bits = [];
      if (conflictedJobIds.has(lease.jobId)) bits.push('job');
      if (conflictedSlotIds.has(lease.slotId)) bits.push('slot');
      // Leave every slot touched by an unexplained conflict out of new starts.
      conflictedSlotIds.add(lease.slotId);
      rejectedLeases.push({
        leaseId: lease.leaseId,
        jobId: lease.jobId,
        slotId: lease.slotId,
        reasonCode: RC.LEASE_CONFLICT,
        detail: `${bits.join('_and_')}_lease_conflict`,
      });
      continue;
    }
    validLeases.push(lease);
  }
  validLeases.sort((a, b) => compareStrings(a.leaseId, b.leaseId));
  const rejectedLeasesUnique = uniqueSortedByJson(rejectedLeases, compareLeaseRejection);
  // A malformed or unknown lease that still names a known job is fail-closed
  // for that job: do not start another attempt on top of an unexplained lease.
  for (const bad of rejectedLeases) {
    if (typeof bad.jobId === 'string' && bad.jobId !== '' && jobsById.has(bad.jobId)) blockedByInvalidLeaseJobIds.add(bad.jobId);
  }

  const initialLeaseById = new Map(validLeases.map((lease) => [lease.leaseId, lease]));
  const activeLeaseById = new Map(validLeases.map((lease) => [lease.leaseId, { ...lease }]));
  const leaseByJob = new Map();
  const leaseBySlot = new Map();
  for (const lease of activeLeaseById.values()) {
    leaseByJob.set(lease.jobId, lease);
    leaseBySlot.set(lease.slotId, lease);
  }
  const watermark = { ...state.fencingTokenByJob };
  for (const lease of activeLeaseById.values()) {
    watermark[lease.jobId] = Math.max(watermark[lease.jobId] ?? 0, lease.fencingToken);
  }

  const consumedAttempts = new Map();
  for (const job of validJobs) consumedAttempts.set(job.id, job.attempts);
  for (const lease of activeLeaseById.values()) {
    if (!consumedAttempts.has(lease.jobId)) continue;
    consumedAttempts.set(lease.jobId, Math.max(consumedAttempts.get(lease.jobId), lease.attempt));
  }

  const mergedBefore = mergeCompletedRecords(state.completed, completedInput.records, []);
  let completedRecordByJob = new Map(mergedBefore.completed.map((rec) => [rec.jobId, rec]));
  const completedKeys = new Set(mergedBefore.allKeys);
  for (const job of validJobs) {
    if (completedRecordByJob.has(job.id)) completedKeys.add(job.idempotencyKey);
  }
  const completedJobIds = new Set(completedRecordByJob.keys());
  const cancelledJobIds = new Set(state.cancelledJobIds);
  const deadletteredJobIds = new Set(state.deadletteredJobIds);
  const completedThisTickJobIds = new Set();
  const cancelledThisTickJobIds = new Set();
  const deadletteredThisTickJobIds = new Set();

  const reclaimedLeases = [];
  const retries = [];
  const deadletters = [];
  const cancellationResults = [];
  const completionsAccepted = [];
  const completionsRejected = [];
  const renewals = [];
  const rejectedRenewals = [];
  const endedLeaseCause = new Map(); // leaseId -> 'expired' | 'cancelled' | 'completed' | 'failed' | 'completed_duplicate'
  const completedLeaseIdsThisTick = new Set();
  const completedThisTickRecords = [];

  const removeLease = (lease) => {
    activeLeaseById.delete(lease.leaseId);
    if (leaseByJob.get(lease.jobId)?.leaseId === lease.leaseId) leaseByJob.delete(lease.jobId);
    if (leaseBySlot.get(lease.slotId)?.leaseId === lease.leaseId) leaseBySlot.delete(lease.slotId);
  };

  const recordAttemptEnded = (lease, retryReason) => {
    const job = jobsById.get(lease.jobId);
    const consumed = Math.max(consumedAttempts.get(job.id) ?? 0, lease.attempt);
    consumedAttempts.set(job.id, consumed);
    if (consumed < job.maxAttempts) {
      retries.push({
        jobId: job.id,
        failedAttempt: lease.attempt,
        nextAttempt: consumed + 1,
        maxAttempts: job.maxAttempts,
        reasonCode: retryReason,
        retryAt: now,
      });
      return;
    }
    deadletteredJobIds.add(job.id);
    deadletteredThisTickJobIds.add(job.id);
    deadletters.push({
      jobId: job.id,
      attempt: lease.attempt,
      attemptsConsumed: consumed,
      maxAttempts: job.maxAttempts,
      reasonCode: RC.DEADLETTER_MAX_ATTEMPTS,
      deadletteredAt: now,
    });
  };

  // --- Cancellations first: cancelling wins over a same-tick completion.
  const cancellationIds = new Map();
  let invalidCancellationEntries = 0;
  for (const raw of rawCancellations) {
    const cancelledId = typeof raw === 'string' ? raw : (isRecord(raw) && typeof raw.jobId === 'string' ? raw.jobId : null);
    if (cancelledId === null || cancelledId === '') {
      invalidCancellationEntries += 1;
      continue;
    }
    cancellationIds.set(cancelledId, (cancellationIds.get(cancelledId) ?? 0) + 1);
  }
  for (const jobId of [...cancellationIds.keys()].sort(compareStrings)) {
    if (!jobsById.has(jobId)) {
      cancellationResults.push({ jobId, outcome: 'unknown_job', reasonCode: RC.CANCELLATION_UNKNOWN_JOB, detail: 'unknown_job', cancelledAt: now, leaseId: null, slotId: null, fencingToken: null, attempt: null });
      continue;
    }
    if (completedJobIds.has(jobId)) {
      cancellationResults.push({ jobId, outcome: 'already_completed', reasonCode: RC.CANCELLATION_ALREADY_COMPLETED, detail: 'job_already_completed', cancelledAt: now, leaseId: null, slotId: null, fencingToken: null, attempt: null });
      continue;
    }
    if (cancelledJobIds.has(jobId)) {
      cancellationResults.push({ jobId, outcome: 'already_cancelled', reasonCode: RC.CANCELLATION_ALREADY_CANCELLED, detail: 'job_already_cancelled', cancelledAt: now, leaseId: null, slotId: null, fencingToken: null, attempt: null });
      continue;
    }
    if (deadletteredJobIds.has(jobId)) {
      cancellationResults.push({ jobId, outcome: 'already_deadlettered', reasonCode: RC.CANCELLATION_ALREADY_DEADLETTERED, detail: 'job_already_deadlettered', cancelledAt: now, leaseId: null, slotId: null, fencingToken: null, attempt: null });
      continue;
    }
    cancelledJobIds.add(jobId);
    cancelledThisTickJobIds.add(jobId);
    const lease = leaseByJob.get(jobId);
    if (lease !== undefined) {
      removeLease(lease);
      endedLeaseCause.set(lease.leaseId, 'cancelled');
      reclaimedLeases.push({
        leaseId: lease.leaseId,
        jobId: lease.jobId,
        slotId: lease.slotId,
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        expiresAt: lease.expiresAt,
        reclaimedAt: now,
        cause: 'cancelled',
        reasonCode: RC.LEASE_CANCELLED,
      });
    }
    cancellationResults.push({
      jobId,
      outcome: 'cancelled',
      reasonCode: RC.JOB_CANCELLED,
      detail: 'job_cancelled',
      cancelledAt: now,
      leaseId: lease === undefined ? null : lease.leaseId,
      slotId: lease === undefined ? null : lease.slotId,
      fencingToken: lease === undefined ? null : lease.fencingToken,
      attempt: lease === undefined ? null : lease.attempt,
    });
  }
  cancellationResults.sort((a, b) => compareStrings(a.jobId, b.jobId));

  // --- Expiry happens before completion/heartbeat acceptance. A lease is
  // stale at the exact boundary now === expiresAt (and afterwards).
  for (const lease of [...activeLeaseById.values()].sort((a, b) => compareStrings(a.leaseId, b.leaseId))) {
    if (now < lease.expiresAt) continue;
    removeLease(lease);
    endedLeaseCause.set(lease.leaseId, 'expired');
    reclaimedLeases.push({
      leaseId: lease.leaseId,
      jobId: lease.jobId,
      slotId: lease.slotId,
      fencingToken: lease.fencingToken,
      attempt: lease.attempt,
      expiresAt: lease.expiresAt,
      reclaimedAt: now,
      cause: 'expired',
      reasonCode: RC.LEASE_EXPIRED_RECLAIMED,
    });
    recordAttemptEnded(lease, RC.RETRY_AFTER_EXPIRY);
  }

  // --- Completion events against the still-live leases.
  const parsedCompletions = [];
  for (const raw of rawCompletions) {
    const parsed = parseCompletionEvent(raw);
    if (!parsed.ok) {
      completionsRejected.push({
        jobId: parsed.jobId ?? null,
        leaseId: parsed.leaseId ?? null,
        fencingToken: parsed.fencingToken ?? null,
        attempt: parsed.attempt ?? null,
        outcome: parsed.outcome ?? null,
        reasonCode: RC.COMPLETION_REJECTED_INVALID,
        detail: parsed.detail,
      });
      continue;
    }
    parsedCompletions.push(parsed.event);
  }
  parsedCompletions.sort((a, b) =>
    compareStrings(a.jobId, b.jobId) ||
    compareStrings(a.leaseId, b.leaseId) ||
    a.fencingToken - b.fencingToken ||
    a.attempt - b.attempt ||
    compareStrings(a.outcome, b.outcome));

  const rejectCompletion = (event, reasonCode, detail) => {
    completionsRejected.push({
      jobId: event.jobId,
      leaseId: event.leaseId,
      fencingToken: event.fencingToken,
      attempt: event.attempt,
      outcome: event.outcome,
      reasonCode,
      detail,
    });
  };

  for (const event of parsedCompletions) {
    const live = activeLeaseById.get(event.leaseId);
    if (live !== undefined) {
      if (live.jobId !== event.jobId) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'lease_job_mismatch');
        continue;
      }
      if (live.fencingToken !== event.fencingToken) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'fencing_token_mismatch');
        continue;
      }
      if (live.attempt !== event.attempt) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_ATTEMPT, 'attempt_mismatch');
        continue;
      }
      removeLease(live);
      completedLeaseIdsThisTick.add(live.leaseId);
      if (event.outcome === 'succeeded') {
        completedJobIds.add(event.jobId);
        completedThisTickJobIds.add(event.jobId);
        const rec = {
          jobId: event.jobId,
          idempotencyKey: jobsById.get(event.jobId).idempotencyKey,
          completedAt: now,
          attempt: live.attempt,
        };
        completedThisTickRecords.push(rec);
        completedRecordByJob.set(rec.jobId, rec);
        completedKeys.add(rec.idempotencyKey);
        endedLeaseCause.set(live.leaseId, 'completed');
        completionsAccepted.push({
          jobId: event.jobId,
          leaseId: live.leaseId,
          slotId: live.slotId,
          fencingToken: live.fencingToken,
          attempt: live.attempt,
          outcome: 'succeeded',
          acceptedAt: now,
        });
      } else {
        endedLeaseCause.set(live.leaseId, 'failed');
        completionsAccepted.push({
          jobId: event.jobId,
          leaseId: live.leaseId,
          slotId: live.slotId,
          fencingToken: live.fencingToken,
          attempt: live.attempt,
          outcome: 'failed',
          acceptedAt: now,
        });
        recordAttemptEnded(live, RC.RETRY_AFTER_FAILURE);
      }
      continue;
    }

    // No live lease. Classify without ever mutating completed state.
    if (cancelledJobIds.has(event.jobId)) {
      rejectCompletion(event, RC.COMPLETION_REJECTED_CANCELLED, 'job_cancelled');
      continue;
    }
    if (completedJobIds.has(event.jobId)) {
      rejectCompletion(event, RC.COMPLETION_REJECTED_DUPLICATE, 'job_already_completed');
      continue;
    }
    if (deadletteredJobIds.has(event.jobId)) {
      rejectCompletion(event, RC.COMPLETION_REJECTED_DEADLETTER, 'job_already_deadlettered');
      continue;
    }
    if (!jobsById.has(event.jobId)) {
      rejectCompletion(event, RC.COMPLETION_REJECTED_UNKNOWN_JOB, 'unknown_job');
      continue;
    }
    const previous = initialLeaseById.get(event.leaseId);
    if (previous !== undefined) {
      if (previous.jobId !== event.jobId) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'lease_job_mismatch');
        continue;
      }
      if (previous.fencingToken !== event.fencingToken) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'fencing_token_mismatch');
        continue;
      }
      if (previous.attempt !== event.attempt) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_ATTEMPT, 'attempt_mismatch');
        continue;
      }
      if (completedLeaseIdsThisTick.has(event.leaseId)) {
        rejectCompletion(event, RC.COMPLETION_REJECTED_DUPLICATE, 'duplicate_completion_event');
        continue;
      }
      const cause = endedLeaseCause.get(event.leaseId);
      if (cause === 'expired') {
        rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'lease_expired_before_completion');
        continue;
      }
      if (cause === 'cancelled') {
        rejectCompletion(event, RC.COMPLETION_REJECTED_CANCELLED, 'lease_cancelled');
        continue;
      }
      if (cause === 'failed') {
        rejectCompletion(event, RC.COMPLETION_REJECTED_DUPLICATE, 'lease_attempt_already_finished');
        continue;
      }
      rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'lease_reclaimed_before_completion');
      continue;
    }
    if ((watermark[event.jobId] ?? 0) > event.fencingToken) {
      rejectCompletion(event, RC.COMPLETION_REJECTED_STALE, 'fencing_token_below_watermark');
      continue;
    }
    rejectCompletion(event, RC.COMPLETION_REJECTED_UNKNOWN_LEASE, 'unknown_lease');
  }

  // --- Heartbeats / renewals for still-live leases only.
  const parsedHeartbeats = [];
  for (const raw of rawHeartbeats) {
    const parsed = parseHeartbeat(raw);
    if (!parsed.ok) {
      rejectedRenewals.push({
        leaseId: parsed.leaseId ?? null,
        jobId: parsed.jobId ?? null,
        fencingToken: parsed.fencingToken ?? null,
        attempt: parsed.attempt ?? null,
        ttlMs: parsed.ttlMs ?? null,
        reasonCode: RC.RENEWAL_REJECTED_INVALID,
        detail: parsed.detail,
      });
      continue;
    }
    parsedHeartbeats.push(parsed.heartbeat);
  }
  const heartbeatsByLease = new Map();
  for (const hb of parsedHeartbeats) {
    if (!heartbeatsByLease.has(hb.leaseId)) heartbeatsByLease.set(hb.leaseId, []);
    heartbeatsByLease.get(hb.leaseId).push(hb);
  }
  const rejectRenewal = (hb, reasonCode, detail) => {
    rejectedRenewals.push({
      leaseId: hb.leaseId,
      jobId: hb.jobId,
      fencingToken: hb.fencingToken,
      attempt: hb.attempt,
      ttlMs: hb.ttlMs,
      reasonCode,
      detail,
    });
  };
  const activeLeaseCountBeforeRenewals = activeLeaseById.size;
  for (const leaseId of [...heartbeatsByLease.keys()].sort(compareStrings)) {
    const heartbeats = heartbeatsByLease.get(leaseId).sort((a, b) =>
      compareStrings(a.jobId, b.jobId) || a.fencingToken - b.fencingToken || a.attempt - b.attempt || (a.ttlMs ?? 0) - (b.ttlMs ?? 0));
    const lease = activeLeaseById.get(leaseId);
    if (lease === undefined) {
      let reasonCode = RC.RENEWAL_REJECTED_UNKNOWN_LEASE;
      let detail = 'unknown_lease';
      const previous = initialLeaseById.get(leaseId);
      if (previous !== undefined) {
        const cause = endedLeaseCause.get(leaseId);
        if (cause === 'expired') {
          reasonCode = RC.RENEWAL_REJECTED_EXPIRED;
          detail = 'lease_already_expired';
        } else if (cause === 'cancelled') {
          reasonCode = RC.RENEWAL_REJECTED_INACTIVE;
          detail = 'lease_cancelled';
        } else {
          reasonCode = RC.RENEWAL_REJECTED_INACTIVE;
          detail = 'lease_already_finished';
        }
      }
      for (const hb of heartbeats) rejectRenewal(hb, reasonCode, detail);
      continue;
    }
    const tokenMatched = [];
    for (const hb of heartbeats) {
      if (hb.jobId !== lease.jobId) {
        rejectRenewal(hb, RC.RENEWAL_REJECTED_JOB, 'job_mismatch');
        continue;
      }
      if (hb.fencingToken !== lease.fencingToken) {
        rejectRenewal(hb, RC.RENEWAL_REJECTED_TOKEN, 'fencing_token_mismatch');
        continue;
      }
      if (hb.attempt !== lease.attempt) {
        rejectRenewal(hb, RC.RENEWAL_REJECTED_ATTEMPT, 'attempt_mismatch');
        continue;
      }
      if (hb.ttlMs !== null && hb.ttlMs > policy.maxLeaseTtlMs) {
        rejectRenewal(hb, RC.RENEWAL_REJECTED_TTL, 'ttlMs_exceeds_maxLeaseTtlMs');
        continue;
      }
      tokenMatched.push(hb);
    }
    if (tokenMatched.length === 0) continue;
    const slot = slotsById.get(lease.slotId);
    if (slot !== undefined && (slot.status === 'draining' || slot.status === 'offline')) {
      for (const hb of tokenMatched) rejectRenewal(hb, RC.RENEWAL_REJECTED_UNAVAILABLE, `slot_${slot.status}`);
      continue;
    }
    if (admissionBase.effectiveSlotsAllowed === 0 || activeLeaseCountBeforeRenewals > admissionBase.effectiveSlotsAllowed) {
      for (const hb of tokenMatched) rejectRenewal(hb, RC.RENEWAL_REJECTED_CAPACITY, admissionBase.effectiveSlotsAllowed === 0 ? 'admission_zero' : 'active_leases_exceed_admission');
      continue;
    }
    let maxTtl = 0;
    for (const hb of tokenMatched) maxTtl = Math.max(maxTtl, hb.ttlMs === null ? policy.leaseTtlMs : hb.ttlMs);
    const nextExpiresAt = now + maxTtl;
    if (!(nextExpiresAt > lease.expiresAt)) {
      for (const hb of tokenMatched) rejectRenewal(hb, RC.RENEWAL_REJECTED_NOT_EXTENDING, 'renewal_does_not_extend_expiry');
      continue;
    }
    const previousExpiresAt = lease.expiresAt;
    lease.expiresAt = nextExpiresAt;
    renewals.push({
      leaseId: lease.leaseId,
      jobId: lease.jobId,
      slotId: lease.slotId,
      fencingToken: lease.fencingToken,
      attempt: lease.attempt,
      renewedAt: now,
      previousExpiresAt,
      expiresAt: nextExpiresAt,
    });
  }
  renewals.sort((a, b) => compareStrings(a.leaseId, b.leaseId));
  const rejectedRenewalsUnique = uniqueSortedByJson(rejectedRenewals, compareEventRejection);

  // --- Capacity accounting after the lifecycle events.
  const liveLeaseCount = activeLeaseById.size;
  const effectiveAllowed = admissionBase.effectiveSlotsAllowed;
  const capacityForNew = effectiveAllowed > 0 ? Math.max(0, effectiveAllowed - liveLeaseCount) : 0;
  const admission = {
    provided: admissionBase.provided,
    requestedSlotsAllowed: admissionBase.requestedSlotsAllowed,
    effectiveSlotsAllowed: effectiveAllowed,
    policyMaxSlots: policy.maxSlots,
    clampedByPolicy: admissionBase.requestedSlotsAllowed !== null && admissionBase.requestedSlotsAllowed > effectiveAllowed && effectiveAllowed === policy.maxSlots && admissionBase.requestedSlotsAllowed > policy.maxSlots,
    blockedByPlanner: admissionBase.blockedByPlanner,
    reasonCode: admissionBase.reasonCode,
    detail: admissionBase.detail,
    upstreamReasonCode: admissionBase.upstreamReasonCode,
    liveLeaseCount,
    capacityForNew,
    overCapacity: effectiveAllowed > 0 && liveLeaseCount > effectiveAllowed,
  };
  const gateClosed = admissionBase.reasonCode !== null || effectiveAllowed === 0;

  // --- Queue depth (invalid values fail closed to zero accepted waiters).
  let maxQueueDepth = policy.maxQueueDepth;
  let maxQueueDepthSource = 'policy';
  if (isRecord(input.queue) && input.queue.maxQueueDepth !== undefined) {
    if (isNonNegativeInteger(input.queue.maxQueueDepth) && input.queue.maxQueueDepth <= 10000) {
      maxQueueDepth = input.queue.maxQueueDepth;
      maxQueueDepthSource = 'queue';
    } else {
      maxQueueDepth = 0;
      maxQueueDepthSource = 'invalid_fail_closed';
    }
  }

  // --- Final decisions for jobs already terminal/continuing before any new starts.
  const decisions = [];
  const decisionByJobId = new Map();
  const putDecision = (decision) => {
    decisionByJobId.set(decision.jobId, decision);
  };
  for (const pd of preDecisions) putDecision(pd);

  const candidateIds = [];
  const agingById = new Map();
  for (const job of validJobs) {
    if (completedJobIds.has(job.id)) {
      const thisTick = completedThisTickJobIds.has(job.id);
      putDecision({
        jobId: job.id,
        outcome: 'completed',
        reasonCode: thisTick ? RC.COMPLETION_ACCEPTED : RC.JOB_ALREADY_COMPLETED,
        detail: thisTick ? 'completion_accepted' : 'job_already_completed',
      });
      continue;
    }
    if (cancelledJobIds.has(job.id)) {
      const thisTick = cancelledThisTickJobIds.has(job.id);
      putDecision({
        jobId: job.id,
        outcome: 'cancelled',
        reasonCode: thisTick ? RC.JOB_CANCELLED : RC.JOB_ALREADY_CANCELLED,
        detail: thisTick ? 'job_cancelled' : 'job_already_cancelled',
      });
      continue;
    }
    if (deadletteredJobIds.has(job.id)) {
      const thisTick = deadletteredThisTickJobIds.has(job.id);
      putDecision({
        jobId: job.id,
        outcome: 'deadletter',
        reasonCode: thisTick ? RC.DEADLETTER_MAX_ATTEMPTS : RC.JOB_ALREADY_DEADLETTERED,
        detail: thisTick ? 'max_attempts_exhausted' : 'job_already_deadlettered',
      });
      continue;
    }
    const live = leaseByJob.get(job.id);
    if (live !== undefined) {
      const info = agingFor(job, now, policy);
      putDecision({
        jobId: job.id,
        outcome: 'continue',
        reasonCode: RC.CONTINUE,
        detail: 'active_lease',
        slotId: live.slotId,
        leaseId: live.leaseId,
        fencingToken: live.fencingToken,
        attempt: live.attempt,
        expiresAt: live.expiresAt,
        effectivePriority: info.effectivePriority,
        agingBoost: info.agingBoost,
        waitedMs: info.waitedMs,
        starved: info.starved,
      });
      continue;
    }
    if ((consumedAttempts.get(job.id) ?? 0) >= job.maxAttempts) {
      // Pending job already at its attempt ceiling: fail closed to deadletter.
      deadletteredJobIds.add(job.id);
      deadletteredThisTickJobIds.add(job.id);
      deadletters.push({
        jobId: job.id,
        attempt: consumedAttempts.get(job.id),
        attemptsConsumed: consumedAttempts.get(job.id),
        maxAttempts: job.maxAttempts,
        reasonCode: RC.DEADLETTER_MAX_ATTEMPTS,
        deadletteredAt: now,
      });
      putDecision({
        jobId: job.id,
        outcome: 'deadletter',
        reasonCode: RC.DEADLETTER_MAX_ATTEMPTS,
        detail: 'attempts_exhausted',
      });
      continue;
    }
    candidateIds.push(job.id);
    agingById.set(job.id, agingFor(job, now, policy));
  }
  candidateIds.sort(compareStrings);

  // --- Static non-schedulable classifications (dependencies, idempotency,
  // conflicts, compatibility) followed by the admission gate.
  const candidateSet = new Set(candidateIds);
  const cycleNodes = dependencyCycleNodes(candidateIds, jobsById, completedJobIds);
  const activeKeyOwner = new Map();
  for (const lease of activeLeaseById.values()) {
    const job = jobsById.get(lease.jobId);
    if (job !== undefined) activeKeyOwner.set(job.idempotencyKey, job.id);
  }
  const keyGroups = new Map();
  for (const jobId of candidateIds) {
    const key = jobsById.get(jobId).idempotencyKey;
    if (!keyGroups.has(key)) keyGroups.set(key, []);
    keyGroups.get(key).push(jobId);
  }
  const canonicalByKey = new Map();
  for (const [key, ids] of keyGroups) {
    ids.sort((a, b) => {
      const ja = jobsById.get(a);
      const jb = jobsById.get(b);
      return ja.submittedAt - jb.submittedAt || compareStrings(a, b);
    });
    canonicalByKey.set(key, ids[0]);
  }
  const compatById = new Map();
  for (const jobId of candidateIds) compatById.set(jobId, compatibilityFor(jobsById.get(jobId), validSlots));

  const staticDeferred = new Map();
  const runnable = [];
  for (const jobId of candidateIds) {
    const job = jobsById.get(jobId);
    const base = { effectivePriority: agingById.get(jobId).effectivePriority, agingBoost: agingById.get(jobId).agingBoost, waitedMs: agingById.get(jobId).waitedMs, starved: agingById.get(jobId).starved };
    if (cycleNodes.has(jobId)) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: RC.DEFER_DEPENDENCY_CYCLE, detail: 'dependency_cycle' });
      continue;
    }
    const unmetDependencies = job.dependencies.filter((dep) => !completedJobIds.has(dep));
    if (unmetDependencies.length > 0) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: RC.DEFER_DEPENDENCY_UNMET, detail: 'dependency_not_completed', unmetDependencies });
      continue;
    }
    if (completedKeys.has(job.idempotencyKey)) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: RC.DEFER_IDEMPOTENCY_COMPLETED, detail: 'completed_idempotency_key' });
      continue;
    }
    if (activeKeyOwner.has(job.idempotencyKey)) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: RC.DEFER_IDEMPOTENCY_ACTIVE, detail: 'active_idempotency_key' });
      continue;
    }
    if (canonicalByKey.get(job.idempotencyKey) !== jobId) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: RC.DEFER_IDEMPOTENCY_DUPLICATE, detail: 'duplicate_idempotency_key' });
      continue;
    }
    if (conflictedJobIds.has(jobId) || blockedByInvalidLeaseJobIds.has(jobId)) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: RC.DEFER_LEASE_CONFLICT, detail: 'invalid_or_conflicting_live_leases' });
      continue;
    }
    const compat = compatById.get(jobId);
    if (compat.compatible.length === 0) {
      staticDeferred.set(jobId, { ...base, outcome: 'defer', reasonCode: compat.reasonCode, detail: 'no_compatible_slot' });
      continue;
    }
    if (gateClosed) {
      staticDeferred.set(jobId, {
        ...base,
        outcome: 'defer',
        reasonCode: admissionBase.reasonCode === RC.DEFER_SLOTS_ALLOWED_ZERO ? RC.DEFER_SLOTS_ALLOWED_ZERO : RC.DEFER_ADMISSION_BLOCKED,
        detail: admissionBase.detail,
        upstreamReasonCode: admissionBase.upstreamReasonCode,
      });
      continue;
    }
    runnable.push(jobId);
  }

  // --- Deterministic assignment loop with optional least-active-owner fairness.
  const ownerActive = new Map();
  const incOwner = (job, delta) => {
    ownerActive.set(job.owner, (ownerActive.get(job.owner) ?? 0) + delta);
  };
  for (const lease of activeLeaseById.values()) {
    const job = jobsById.get(lease.jobId);
    if (job !== undefined) incOwner(job, 1);
  }
  const rankComparator = (aId, bId) => {
    const a = jobsById.get(aId);
    const b = jobsById.get(bId);
    const ai = agingById.get(aId);
    const bi = agingById.get(bId);
    if (ai.effectivePriority !== bi.effectivePriority) return bi.effectivePriority - ai.effectivePriority;
    if (policy.fairShareAcrossOwners) {
      const ao = ownerActive.get(a.owner) ?? 0;
      const bo = ownerActive.get(b.owner) ?? 0;
      if (ao !== bo) return ao - bo;
    }
    if (a.submittedAt !== b.submittedAt) return a.submittedAt - b.submittedAt;
    return compareStrings(aId, bId);
  };
  const isStartableSlot = (slot) => slot.status === 'idle' && !leaseBySlot.has(slot.id) && !conflictedSlotIds.has(slot.id);
  const idleStartableSlotFor = (jobId) => {
    const compat = compatById.get(jobId).compatible;
    for (const slot of compat) {
      if (isStartableSlot(slot)) return slot;
    }
    return null;
  };

  const assignments = [];
  const admissionOrder = [];
  const usedLeaseIds = new Set(activeLeaseById.keys());
  for (const lease of initialLeaseById.values()) usedLeaseIds.add(lease.leaseId);
  let slotsRemaining = capacityForNew;
  let remaining = [...runnable];
  while (slotsRemaining > 0 && remaining.length > 0) {
    const ranked = [...remaining].sort(rankComparator);
    let chosen = null;
    let chosenSlot = null;
    for (const jobId of ranked) {
      const slot = idleStartableSlotFor(jobId);
      if (slot !== null) {
        chosen = jobId;
        chosenSlot = slot;
        break;
      }
    }
    if (chosen === null) break;
    const job = jobsById.get(chosen);
    const attempt = (consumedAttempts.get(job.id) ?? 0) + 1;
    const fencingToken = (watermark[job.id] ?? 0) + 1;
    watermark[job.id] = fencingToken;
    let leaseId = `lease:${chosenSlot.id}:${job.id}:${attempt}:${fencingToken}`;
    let suffix = 0;
    while (usedLeaseIds.has(leaseId)) {
      suffix += 1;
      leaseId = `lease:${chosenSlot.id}:${job.id}:${attempt}:${fencingToken}#${suffix}`;
    }
    usedLeaseIds.add(leaseId);
    const expiresAt = now + policy.leaseTtlMs;
    const lease = { leaseId, jobId: job.id, slotId: chosenSlot.id, fencingToken, expiresAt, attempt };
    activeLeaseById.set(leaseId, lease);
    leaseByJob.set(job.id, lease);
    leaseBySlot.set(chosenSlot.id, lease);
    consumedAttempts.set(job.id, attempt);
    incOwner(job, 1);
    assignments.push({
      jobId: job.id,
      slotId: chosenSlot.id,
      leaseId,
      fencingToken,
      attempt,
      startedAt: now,
      expiresAt,
    });
    admissionOrder.push(job.id);
    remaining = remaining.filter((id) => id !== chosen);
    slotsRemaining -= 1;
  }
  assignments.sort((a, b) => compareStrings(a.jobId, b.jobId));

  // --- Decisions for runnable jobs: started, static deferral, or capacity wait.
  const assignedIds = new Set(assignments.map((a) => a.jobId));
  for (const jobId of runnable) {
    const info = agingById.get(jobId);
    if (assignedIds.has(jobId)) continue;
    const staticDecision = staticDeferred.get(jobId);
    if (staticDecision !== undefined) continue; // unreachable for runnable, kept explicit
    const compatible = compatById.get(jobId).compatible;
    const freeNow = compatible.some((slot) => isStartableSlot(slot));
    const slotStatuses = compatible.map((slot) => slot.status);
    let reasonCode = RC.DEFER_CAPACITY_BUSY;
    let detail = 'no_free_compatible_slot';
    if (slotStatuses.every((status) => status === 'draining' || status === 'offline')) {
      reasonCode = RC.DEFER_SLOT_UNAVAILABLE;
      detail = 'all_compatible_slots_unavailable';
    } else if (slotsRemaining === 0 && freeNow) {
      reasonCode = RC.DEFER_CAPACITY_BUSY;
      detail = 'slots_allowed_reached';
    } else if (capacityForNew === 0 && freeNow) {
      reasonCode = RC.DEFER_CAPACITY_BUSY;
      detail = 'capacity_for_new_zero';
    }
    // Filled below with queue-position/backpressure decision; temporary record.
    staticDeferred.set(jobId, {
      outcome: 'defer',
      reasonCode,
      detail,
      effectivePriority: info.effectivePriority,
      agingBoost: info.agingBoost,
      waitedMs: info.waitedMs,
      starved: info.starved,
    });
  }

  // Waiting order uses the final owner loads (deterministic post-assignment).
  const waitingQueued = runnable.filter((id) => !assignedIds.has(id)).sort(rankComparator);
  let backpressureRejected = 0;
  let acceptedWaiting = 0;
  let oldestWaitMs = null;
  for (let i = 0; i < waitingQueued.length; i += 1) {
    const jobId = waitingQueued[i];
    const baseDecision = staticDeferred.get(jobId);
    const withinDepth = i < maxQueueDepth;
    let decision;
    const waitingInfo = agingById.get(jobId);
    if (oldestWaitMs === null || waitingInfo.waitedMs > oldestWaitMs) oldestWaitMs = waitingInfo.waitedMs;
    if (withinDepth) {
      acceptedWaiting += 1;
      const info = agingById.get(jobId);
      decision = {
        jobId,
        ...baseDecision,
        queuePosition: i + 1,
        effectivePriority: info.effectivePriority,
        agingBoost: info.agingBoost,
        waitedMs: info.waitedMs,
        starved: info.starved,
      };
    } else {
      backpressureRejected += 1;
      const info = agingById.get(jobId);
      decision = {
        jobId,
        outcome: 'defer',
        reasonCode: RC.DEFER_BACKPRESSURE,
        detail: 'queue_depth_exceeded',
        queuePosition: i + 1,
        effectivePriority: info.effectivePriority,
        agingBoost: info.agingBoost,
        waitedMs: info.waitedMs,
        starved: info.starved,
      };
    }
    putDecision(decision);
  }
  const waiting = waitingQueued.length;
  const backpressure = {
    maxQueueDepth,
    maxQueueDepthSource,
    waiting,
    acceptedWaiting,
    rejected: backpressureRejected,
    saturated: waiting > 0 && acceptedWaiting >= maxQueueDepth,
    oldestWaitMs: oldestWaitMs === null ? null : oldestWaitMs,
  };

  for (const assigned of assignments) {
    putDecision({
      jobId: assigned.jobId,
      outcome: 'start',
      reasonCode: RC.START,
      detail: 'admitted_to_worker_slot',
      slotId: assigned.slotId,
      leaseId: assigned.leaseId,
      fencingToken: assigned.fencingToken,
      attempt: assigned.attempt,
      startedAt: assigned.startedAt,
      expiresAt: assigned.expiresAt,
      effectivePriority: agingById.get(assigned.jobId).effectivePriority,
      agingBoost: agingById.get(assigned.jobId).agingBoost,
      waitedMs: agingById.get(assigned.jobId).waitedMs,
      starved: agingById.get(assigned.jobId).starved,
    });
  }
  for (const [jobId, decision] of staticDeferred) {
    if (!decisionByJobId.has(jobId)) putDecision({ jobId, ...decision });
  }
  for (const [jobId, decision] of decisionByJobId) {
    if (decision.jobId === undefined) decisionByJobId.set(jobId, { jobId, ...decision });
  }
  for (const decision of decisionByJobId.values()) decisions.push(decision);
  decisions.sort(compareDecision);

  // --- Completed list (all known, deduped by jobId), active leases, slots view.
  const completed = [...completedRecordByJob.values()].sort((a, b) => compareStrings(a.jobId, b.jobId));
  const activeLeases = [...activeLeaseById.values()]
    .map((lease) => ({
      leaseId: lease.leaseId,
      jobId: lease.jobId,
      slotId: lease.slotId,
      fencingToken: lease.fencingToken,
      attempt: lease.attempt,
      expiresAt: lease.expiresAt,
    }))
    .sort((a, b) => compareStrings(a.leaseId, b.leaseId));
  const slots = validSlots.map((slot) => ({
    slotId: slot.id,
    deviceId: slot.deviceId,
    modelId: slot.modelId,
    qualityTier: slot.qualityTier,
    status: slot.status,
    qualifiedTaskClasses: [...slot.qualifiedTaskClasses],
    activeLeaseId: leaseBySlot.get(slot.id)?.leaseId ?? null,
  }));
  const fairnessOwners = [...ownerActive.entries()]
    .map(([owner, activeLeaseCount]) => ({ owner, activeLeaseCount }))
    .sort((a, b) => compareNullableStrings(a.owner, b.owner));

  completionsRejected.sort(compareEventRejection);
  completionsAccepted.sort((a, b) => compareStrings(a.jobId, b.jobId) || compareStrings(a.leaseId, b.leaseId) || compareStrings(a.outcome, b.outcome));
  retries.sort((a, b) => compareStrings(a.jobId, b.jobId));
  deadletters.sort((a, b) => compareStrings(a.jobId, b.jobId));
  reclaimedLeases.sort((a, b) => compareStrings(a.leaseId, b.leaseId));
  rejectedLeasesUnique.sort(compareLeaseRejection);
  rejectedSlotsUnique.sort((a, b) => compareNullableStrings(a.slotId, b.slotId) || compareStrings(a.reasonCode, b.reasonCode) || compareStrings(a.detail, b.detail));

  const outcomeCounts = { start: 0, continue: 0, defer: 0, reject: 0, completed: 0, cancelled: 0, deadletter: 0 };
  for (const decision of decisions) {
    if (Object.prototype.hasOwnProperty.call(outcomeCounts, decision.outcome)) outcomeCounts[decision.outcome] += 1;
  }

  const counts = {
    inputSlots: rawSlots.length,
    validSlots: validSlots.length,
    rejectedSlots: rejectedSlotsUnique.length,
    inputJobs: rawJobs.length,
    validJobs: validJobs.length,
    rejectedJobs: rawJobs.length - validJobs.length,
    inputLeases: rawLeases.length,
    validLeases: validLeases.length,
    rejectedLeases: rejectedLeasesUnique.length,
    activeLeases: activeLeaseById.size,
    assignments: assignments.length,
    renewals: renewals.length,
    rejectedRenewals: rejectedRenewalsUnique.length,
    reclaimedLeases: reclaimedLeases.length,
    retries: retries.length,
    deadletters: deadletters.length,
    cancellations: cancellationResults.filter((r) => r.outcome === 'cancelled').length,
    completionsAccepted: completionsAccepted.length,
    completionsRejected: completionsRejected.length,
    completed: completed.length,
    waiting,
    backpressureRejected,
    invalidJobEntries: invalidJobEntries.reduce((sum, e) => sum + e.count, 0),
    invalidCompletedEntries: completedInput.invalid,
    invalidCancellationEntries,
    start: outcomeCounts.start,
    continue: outcomeCounts.continue,
    defer: outcomeCounts.defer,
    reject: outcomeCounts.reject,
    completedDecisions: outcomeCounts.completed,
    cancelledDecisions: outcomeCounts.cancelled,
    deadletterDecisions: outcomeCounts.deadletter,
  };

  // --- Round-trippable state for the next tick.
  const sortedWatermark = {};
  for (const jobId of Object.keys(watermark).sort(compareStrings)) sortedWatermark[jobId] = watermark[jobId];
  const nextState = {
    version: LOCAL_MODEL_WORKER_BROKER_STATE_VERSION,
    updatedAt: now,
    fencingTokenByJob: sortedWatermark,
    completed: completed.map((rec) => ({ ...rec })),
    cancelledJobIds: [...cancelledJobIds].sort(compareStrings),
    deadletteredJobIds: [...deadletteredJobIds].sort(compareStrings),
  };

  const report = {
    format: LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT,
    version: LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION,
    now,
    scope: 'deterministic_worker_slot_leases_below_the_shared_local_model_planner',
    admission,
    slots,
    rejectedSlots: rejectedSlotsUnique,
    decisions,
    admissionOrder,
    assignments,
    renewals,
    rejectedRenewals: rejectedRenewalsUnique,
    reclaimedLeases,
    rejectedLeases: rejectedLeasesUnique,
    activeLeases,
    retries,
    deadletters,
    cancellations: cancellationResults,
    completions: { accepted: completionsAccepted, rejected: completionsRejected },
    completed,
    backpressure,
    fairness: { enabled: policy.fairShareAcrossOwners, owners: fairnessOwners },
    invalidJobEntries,
    counts,
    policy,
    state: nextState,
    sideEffects: false,
    advisoryOnly: true,
    spawnsWorkers: false,
    performsActions: false,
    measuredSpeedup: null,
    boundaries: {
      spawnsWorkers: false,
      spawnsSubagents: false,
      usesCloud: false,
      killsOrSignalsWorkers: false,
      loadsOrUnloadsModels: false,
      readsClockOrRandomness: false,
      startsTimers: false,
      performsActions: false,
      writesFiles: false,
    },
    claims: {
      measuredSpeedup: null,
      concurrencySpeedupAssumed: false,
      speedupClaim: 'not_asserted',
      workersActuallyStarted: 0,
    },
    evidence: {
      testedSafeMaxConcurrent: LOCAL_MODEL_WORKER_BROKER_EVIDENCE.testedSafeMaxConcurrent,
      source: LOCAL_MODEL_WORKER_BROKER_EVIDENCE.source,
      note: LOCAL_MODEL_WORKER_BROKER_EVIDENCE.note,
    },
  };

  return deepFreeze(report);
}

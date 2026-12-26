// localModelPoolController.js — pure local-model pool controller composing
// the shared-slot concurrency policy with the fenced worker-slot broker.
//
// Task: DEVICE-B-LOCAL-MODEL-POOL-CONTROLLER · tree tree-5b69afa374319480
//
// What this module does
// ---------------------
// tickLocalModelPool({ now, device, model, jobs, slots, leases, events,
//                     completed, state, policy }) composes:
//
//   1. localModelConcurrencyPolicy.planLocalModelConcurrency
//      — capacity / telemetry / quality / CI / Kiorly gates and slotsAllowed.
//   2. localModelWorkerBroker.planLocalModelWorkerBroker
//      — queue, leases, fencing tokens, renewals, reclaims, retries,
//        deadletter and backpressure below that slotsAllowed ceiling.
//
// It returns ONE deeply frozen, JSON-serialisable advisory report with the
// composed plan and the caller-owned next state. Both sibling modules are used
// unchanged; their full reports are kept under `layers` as provenance.
//
// Caller contract (summary)
// -------------------------
//   now      finite epoch-ms number (required, injected clock).
//   device   device descriptor + telemetry snapshot (see the concurrency policy).
//   model    model metadata + qualification + measuredParallelism (see policy).
//   jobs     unified job records. Each job is BOTH a concurrency-policy request
//            and a broker job:
//              id, taskClass, priority,
//              submittedAt (or submitedAt; used as the policy queuedAt),
//              requiredTier, idempotencyKey, attempts, maxAttempts,
//              owner?, modelId?, deviceId?, dependencies?,
//              qualityTier? (falls back to requiredTier for the policy),
//              queuedAt? (only used when submittedAt/submitedAt is absent).
//            A job missing broker fields is rejected by the broker; fail closed.
//            `requests` is accepted as an alias for `jobs` when jobs is absent.
//   slots    broker slot descriptors (id, modelId, deviceId?, qualityTier,
//            qualifiedTaskClasses, status: idle|busy|draining|offline).
//   leases   live lease records ({ leaseId, jobId, slotId, fencingToken,
//            expiresAt, attempt }). When omitted, state.leases is used.
//   events   { completions?, heartbeats?, cancellations? } as in the broker.
//   completed  completed records, as in the broker.
//   state    caller-owned previous report.state. It binds deviceId/modelId and
//            carries { concurrency, broker, leases }. Passing it back to the
//            next tick keeps fencing tokens, attempt accounting, completed /
//            cancelled / deadlettered ids, aging firstSeenAt and the live
//            leases. A foreign/malformed state throws invalid_state.
//   policy   { concurrency?: <planLocalModelConcurrency overrides>,
//              broker?:      <planLocalModelWorkerBroker overrides> }.
//            The two layers must share one aging clock and one queue depth;
//            mismatched overrides throw invalid_policy. The effective total
//            slot ceiling is min(concurrency.maxSlots, broker.maxSlots): the
//            policy is evaluated with that ceiling so its preemption decisions
//            never exceed what the broker may actually hold.
//
// Composition semantics (fail closed)
// -----------------------------------
// - The concurrency-plan `slotsAllowed` is passed to the broker as
//   queue.slotsAllowed (and its blocker/blocked flag + policy maxQueueDepth).
//   broker policy.maxSlots can only tighten it. Neither layer can raise the
//   other: the effective ceiling is min(policy slotsAllowed, broker maxSlots).
// - Policy `active` entries are derived each tick from the caller-supplied
//   leases (only syntactically valid leases naming a supplied job). Live
//   leases are therefore the occupancy source of truth for the policy too;
//   the previous policy `seen` map and admittedAt values still round-trip.
// - The broker is the ONLY scheduler of starts/leases. Policy gates (global
//   blocker, slotsAllowed 0, defer_model_quality, defer_invalid_request and
//   the other non-capacity reasons) are never overridden. A broker start is
//   accepted when the policy decided `admit` or `continue`, or when the policy
//   deferred that job only for capacity / memory / backpressure: the broker
//   assigns within the same slotsAllowed ceiling after processing this tick's
//   lifecycle events, so a slot freed now can be reused on the same tick.
//   A broker start for a policy-gated job is suppressed and the policy reason
//   is kept. A policy `preempt` always wins over a broker `continue`; a broker
//   terminal outcome (completed/cancelled/deadletter) always wins.
// - Accepted renewals are restricted to jobs whose composed outcome is
//   `continue`; a renewal for a preempted lease is listed in suppressedRenewals
//   and never in state.leases. Reclaims/retries/deadletters are the broker's.
// - state.leases and state.concurrency.active are the composed live leases
//   after this tick (started + continued, NOT preempted). A preemption is a
//   cooperative drain recommendation; the caller applies it by adopting
//   report.state and asking the worker to release its slot.
// - Missing/malformed telemetry or model metadata becomes the policy's own
//   structured blocker with slotsAllowed 0 and zero starts. Per-record
//   malformed jobs/slots/leases are rejected/deferred by the sibling modules;
//   malformed top-level input, policy or state throw a typed
//   LocalModelPoolControllerError. Nothing is ever scheduled on a bad input.
//
// Idempotence and round-trip
// --------------------------
// tick is a pure function of its input. The same input returns the same frozen
// report and never mutates caller objects (already-frozen inputs are accepted).
// report.state includes the live leases produced by this tick, so calling
// tickLocalModelPool({ ...inputs, leases: undefined, state: report.state })
// again continues the same leases (no new start, same fencing tokens) instead
// of double-assigning. Passing the SAME unchanged previous state again returns
// the same plan (again, not a second assignment). Omit leases to use
// state.leases, or pass an explicit lease list (e.g. after a completion or a
// caller-side slot release) to override it for that tick.
//
// What this module is NOT (by construction)
// -----------------------------------------
// - No ambient clock, randomness, timers, filesystem, network, subprocess or
//   environment access. `now` is an explicit input. The only imports are the
//   two pure sibling planners (acyclic: neither imports this module).
// - Advisory only: it does not spawn workers/subagents, call HTTP, kill or
//   signal anything, load/unload a model, or start timers.
// - No speedup/throughput/latency/cost improvement is measured or claimed.
//   measuredParallelism is only a caller-supplied cap.
// - One device and one already-loaded model instance per tick. Whether the
//   device may run local inference at all remains
//   localAIResourceScheduler.planLocalAIAdmission's decision.
//
// Report highlights
// -----------------
//   plan.{starts,continues,preemptions,deferred,rejected,renewals,reclaims,
//         retries,deadletters,cancellations,completions,rejectedLeases,
//         rejectedRenewals,rejectedSlots,suppressedRenewals,activeLeases,
//         admissionOrder,counts,reasons}
//   decisions[]   composed per-job outcome with both layer outcomes/reasons
//   blockers[]    structured policy/broker global gates
//   limitations[] structured static limitations
//   provenance / telemetry / evidence   caller snapshot provenance + w818
//   state         caller-owned next state (concurrency + broker + leases)
//   layers        raw frozen sibling reports (including their own states)

import {
  planLocalModelConcurrency,
  resolveLocalModelConcurrencyPolicy,
  LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT,
  LOCAL_MODEL_CONCURRENCY_REPORT_VERSION,
  LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
  LOCAL_MODEL_CONCURRENCY_REASON_CODES,
} from './localModelConcurrencyPolicy.js';
import {
  planLocalModelWorkerBroker,
  resolveLocalModelWorkerBrokerPolicy,
  LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT,
  LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION,
  LOCAL_MODEL_WORKER_BROKER_STATE_VERSION,
} from './localModelWorkerBroker.js';

export const LOCAL_MODEL_POOL_CONTROLLER_VERSION = 1;
export const LOCAL_MODEL_POOL_REPORT_FORMAT = 'shall-local-model-pool-controller-plan';
export const LOCAL_MODEL_POOL_REPORT_VERSION = 1;
export const LOCAL_MODEL_POOL_STATE_VERSION = 1;

export const LOCAL_MODEL_POOL_DISPOSITIONS = Object.freeze([
  'start',
  'continue',
  'preempt',
  'defer',
  'reject',
  'completed',
  'cancelled',
  'deadletter',
]);

/** Controller-only reason codes used when composition has to fail closed. */
export const LOCAL_MODEL_POOL_CONTROLLER_REASON_CODES = Object.freeze({
  ADMIT_WITHOUT_BROKER_DECISION: 'defer_admit_without_broker_decision',
  CONTINUE_WITHOUT_LIVE_LEASE: 'defer_policy_continue_without_live_lease',
  ADMISSION_DECISION_MISSING: 'defer_admission_decision_missing',
});

export const LOCAL_MODEL_POOL_COMPOSITION = Object.freeze({
  outerAdmissionPlanner: 'localAIResourceScheduler.planLocalAIAdmission',
  concurrencyPlanner: 'localModelConcurrencyPolicy.planLocalModelConcurrency',
  workerBroker: 'localModelWorkerBroker.planLocalModelWorkerBroker',
  controller: 'localModelPoolController.tickLocalModelPool',
  replacesOuterAdmission: false,
  scope: 'shared_worker_slots_for_one_already_loaded_local_model_instance',
  jobFieldMapping: Object.freeze({
    id: 'job.id is the policy requestId and broker jobId',
    taskClass: 'job.taskClass (same closed vocabulary in both siblings)',
    priority: 'job.priority (policy accepts any finite number; broker requires an integer)',
    queuedAt: 'job.submittedAt (or submitedAt) mapped to policy queuedAt; policy firstSeenAt ages identically',
    qualityTier: 'job.qualityTier when supplied, else job.requiredTier mapped to the policy qualityTier',
  }),
});

export const LOCAL_MODEL_POOL_LIMITATIONS = Object.freeze([
  Object.freeze({
    code: 'outer_device_admission_not_evaluated',
    detail: 'This controller only composes shared-slot policy and worker-slot leasing for one already-loaded local model. Whether the device may run local inference at all remains localAIResourceScheduler.planLocalAIAdmission.',
  }),
  Object.freeze({
    code: 'caller_supplied_telemetry_not_verified',
    detail: 'Device telemetry, model qualification, measuredParallelism, slots and leases are caller-supplied snapshots; nothing here samples hardware or verifies their accuracy beyond the policy staleness rules.',
  }),
  Object.freeze({
    code: 'single_device_single_loaded_model_instance',
    detail: 'One device and one already-loaded model instance are planned per tick; there is no cross-device scheduling and no model load or unload.',
  }),
  Object.freeze({
    code: 'cooperative_preemption_only',
    detail: 'A preempt outcome is an advisory request to drain the worker cooperatively and release the slot. Nothing here kills or signals a worker.',
  }),
  Object.freeze({
    code: 'no_speedup_or_improvement_claim',
    detail: 'No speedup, throughput, latency or cost improvement is measured or claimed. measuredParallelism is only a caller-supplied cap and the static w818 evidence is not a live measurement.',
  }),
  Object.freeze({
    code: 'fail_closed_may_leave_capacity_unused',
    detail: 'A job admitted by the concurrency policy may still be deferred or rejected by broker compatibility, dependency, idempotency or lease gates. The controller never overrides the broker and may leave a slot unused rather than start an unauthorized job.',
  }),
  Object.freeze({
    code: 'leases_are_the_occupancy_source_of_truth',
    detail: 'The concurrency policy sees the caller-supplied leases as active requests. If leases omit a worker that is actually running, the plan cannot know about it.',
  }),
  Object.freeze({
    code: 'state_is_bound_to_device_and_model',
    detail: 'Previous controller state is bound to deviceId/modelId and carries fencing watermarks; stale or mismatched state throws invalid_state instead of rescheduling.',
  }),
]);

export class LocalModelPoolControllerError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'LocalModelPoolControllerError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}
function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return value;
}
function wrapLayerError(error, layer) {
  if (error instanceof LocalModelPoolControllerError) return error;
  const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'invalid_input';
  const message = isRecord(error) && typeof error.message === 'string' ? error.message : String(error);
  return new LocalModelPoolControllerError(code, `[${layer}] ${message}`, error);
}
function invalidPolicy(message) {
  throw new LocalModelPoolControllerError('invalid_policy', message);
}
function invalidState(message) {
  throw new LocalModelPoolControllerError('invalid_state', message);
}
function invalidInput(message) {
  throw new LocalModelPoolControllerError('invalid_input', message);
}
function readDeviceId(device) {
  return isRecord(device) && typeof device.id === 'string' && device.id.trim() !== '' ? device.id.trim() : null;
}
function readModelId(model) {
  return isRecord(model) && typeof model.id === 'string' && model.id.trim() !== '' ? model.id.trim() : null;
}

/**
 * Resolve the two sibling policies for the controller.
 *
 * @param {object} [policy] { concurrency?: overrides, broker?: overrides }
 * @returns {object} frozen { concurrency, broker, effectiveMaxSlots }
 */
export function resolveLocalModelPoolPolicy(policy) {
  let concurrencyOverrides;
  let brokerOverrides;
  if (policy === undefined || policy === null) {
    concurrencyOverrides = undefined;
    brokerOverrides = undefined;
  } else {
    if (!isRecord(policy)) invalidPolicy('policy must be a plain object');
    for (const key of Object.keys(policy)) {
      if (key !== 'concurrency' && key !== 'broker') {
        invalidPolicy(`unknown policy key: ${key} (use policy.concurrency or policy.broker)`);
      }
    }
    concurrencyOverrides = policy.concurrency;
    brokerOverrides = policy.broker;
    if (concurrencyOverrides !== undefined && concurrencyOverrides !== null && !isRecord(concurrencyOverrides)) {
      invalidPolicy('policy.concurrency must be a plain object of concurrency-policy overrides');
    }
    if (brokerOverrides !== undefined && brokerOverrides !== null && !isRecord(brokerOverrides)) {
      invalidPolicy('policy.broker must be a plain object of worker-broker overrides');
    }
  }

  let concurrency;
  try {
    concurrency = resolveLocalModelConcurrencyPolicy(concurrencyOverrides === null ? undefined : concurrencyOverrides);
  } catch (error) {
    throw wrapLayerError(error, 'localModelConcurrencyPolicy.resolve');
  }
  let broker;
  try {
    broker = resolveLocalModelWorkerBrokerPolicy(brokerOverrides === null ? undefined : brokerOverrides);
  } catch (error) {
    throw wrapLayerError(error, 'localModelWorkerBroker.resolve');
  }

  // One aging clock and one queue depth for both layers: otherwise the policy
  // would rank/queue with different numbers than the broker that assigns.
  if (concurrency.agingIntervalMs !== broker.agingIntervalMs) {
    invalidPolicy('policy.concurrency.agingIntervalMs must equal policy.broker.agingIntervalMs');
  }
  if (concurrency.agingBoost !== broker.agingBoost) {
    invalidPolicy('policy.concurrency.agingBoost must equal policy.broker.agingBoost');
  }
  if (concurrency.maxAgingBoost !== broker.maxAgingBoost) {
    invalidPolicy('policy.concurrency.maxAgingBoost must equal policy.broker.maxAgingBoost');
  }
  if (concurrency.starvationDeadlineMs !== broker.starvationThresholdMs) {
    invalidPolicy('policy.concurrency.starvationDeadlineMs must equal policy.broker.starvationThresholdMs');
  }
  if (concurrency.maxQueueDepth !== broker.maxQueueDepth) {
    invalidPolicy('policy.concurrency.maxQueueDepth must equal policy.broker.maxQueueDepth');
  }

  return deepFreeze({
    concurrency,
    broker,
    effectiveMaxSlots: Math.min(concurrency.maxSlots, broker.maxSlots),
  });
}

function normalizeControllerState(rawState, deviceId, modelId) {
  const empty = { seen: null, admittedAtById: new Map(), broker: undefined, leases: undefined };
  if (rawState === undefined || rawState === null) return empty;
  if (!isRecord(rawState)) invalidState('state must be a plain object');
  if (rawState.version !== undefined && rawState.version !== LOCAL_MODEL_POOL_STATE_VERSION) {
    invalidState(`unsupported state.version: ${String(rawState.version)}`);
  }
  const hasControllerField = rawState.concurrency !== undefined || rawState.broker !== undefined || rawState.leases !== undefined;
  const hasLayerOnlyField = rawState.active !== undefined || rawState.seen !== undefined
    || rawState.fencingTokenByJob !== undefined || rawState.deadletteredJobIds !== undefined
    || rawState.cancelledJobIds !== undefined || rawState.completed !== undefined;
  if (!hasControllerField && hasLayerOnlyField) {
    invalidState('state is a sibling layer state, not a controller state (expected concurrency, broker and leases)');
  }
  if (rawState.concurrency !== undefined && !isRecord(rawState.concurrency)) invalidState('state.concurrency must be an object');
  if (rawState.broker !== undefined && !isRecord(rawState.broker)) invalidState('state.broker must be an object');
  if (rawState.leases !== undefined && !Array.isArray(rawState.leases)) invalidState('state.leases must be an array');

  const prevConcurrency = isRecord(rawState.concurrency) ? rawState.concurrency : null;
  const stateDeviceId = typeof rawState.deviceId === 'string' && rawState.deviceId !== ''
    ? rawState.deviceId
    : (prevConcurrency !== null && typeof prevConcurrency.deviceId === 'string' && prevConcurrency.deviceId !== '' ? prevConcurrency.deviceId : null);
  if (stateDeviceId !== null && deviceId !== null && stateDeviceId !== deviceId) {
    invalidState(`state_device_mismatch:${stateDeviceId}->${deviceId}`);
  }
  const stateModelId = typeof rawState.modelId === 'string' && rawState.modelId !== ''
    ? rawState.modelId
    : (prevConcurrency !== null && typeof prevConcurrency.modelId === 'string' && prevConcurrency.modelId !== '' ? prevConcurrency.modelId : null);
  if (stateModelId !== null && modelId !== null && stateModelId !== modelId) {
    invalidState(`state_model_mismatch:${stateModelId}->${modelId}`);
  }

  let seen = null;
  const admittedAtById = new Map();
  if (prevConcurrency !== null) {
    if (isRecord(prevConcurrency.seen)) seen = prevConcurrency.seen;
    if (Array.isArray(prevConcurrency.active)) {
      for (const entry of prevConcurrency.active) {
        if (!isRecord(entry) || typeof entry.requestId !== 'string' || entry.requestId === '' || admittedAtById.has(entry.requestId)) continue;
        if (isFiniteNumber(entry.admittedAt)) admittedAtById.set(entry.requestId, entry.admittedAt);
      }
    }
  }
  return {
    seen,
    admittedAtById,
    broker: isRecord(rawState.broker) ? rawState.broker : undefined,
    leases: Array.isArray(rawState.leases) ? rawState.leases : undefined,
  };
}

function jobToPolicyRequest(rawJob) {
  if (!isRecord(rawJob)) return rawJob;
  const request = { id: rawJob.id, taskClass: rawJob.taskClass };
  if (rawJob.priority !== undefined) request.priority = rawJob.priority;
  let submittedAt;
  if (rawJob.submittedAt !== undefined) submittedAt = rawJob.submittedAt;
  else if (rawJob.submitedAt !== undefined) submittedAt = rawJob.submitedAt;
  if (submittedAt !== undefined) request.queuedAt = submittedAt;
  else if (rawJob.queuedAt !== undefined) request.queuedAt = rawJob.queuedAt;
  if (rawJob.qualityTier !== undefined) request.qualityTier = rawJob.qualityTier;
  else if (rawJob.requiredTier !== undefined) request.qualityTier = rawJob.requiredTier;
  return request;
}

function leaseLooksValid(lease) {
  return isRecord(lease)
    && typeof lease.leaseId === 'string' && lease.leaseId !== ''
    && typeof lease.jobId === 'string' && lease.jobId !== ''
    && typeof lease.slotId === 'string' && lease.slotId !== ''
    && isPositiveInteger(lease.fencingToken)
    && isFiniteNumber(lease.expiresAt)
    && isPositiveInteger(lease.attempt);
}

function derivePolicyActiveEntries(leases, jobById, slotIdOrder, admittedAtById, now) {
  const activeByJob = new Map();
  for (const lease of leases) {
    if (!leaseLooksValid(lease) || !jobById.has(lease.jobId) || activeByJob.has(lease.jobId)) continue;
    const job = jobById.get(lease.jobId);
    const slotIndex = slotIdOrder.indexOf(lease.slotId);
    activeByJob.set(lease.jobId, {
      requestId: lease.jobId,
      slot: slotIndex >= 0 ? slotIndex : null,
      admittedAt: admittedAtById.get(lease.jobId) ?? (isFiniteNumber(lease.admittedAt) ? lease.admittedAt : now),
      taskClass: typeof job.taskClass === 'string' ? job.taskClass : null,
    });
  }
  return [...activeByJob.values()].sort((a, b) => compareStrings(a.requestId, b.requestId));
}

function countByReason(decisions) {
  const counts = {};
  for (const decision of decisions) {
    if (typeof decision.reasonCode !== 'string') continue;
    counts[decision.reasonCode] = (counts[decision.reasonCode] ?? 0) + 1;
  }
  const sorted = {};
  for (const key of Object.keys(counts).sort(compareStrings)) sorted[key] = counts[key];
  return sorted;
}

const BROKER_TERMINAL_OUTCOMES = new Set(['completed', 'cancelled', 'deadletter']);
const CONTROLLER_RC = LOCAL_MODEL_POOL_CONTROLLER_REASON_CODES;
// A policy defer for one of these reasons is a CAPACITY decision (the total
// slotsAllowed ceiling still applies to the broker), not a per-job gate. The
// broker may schedule such a job when its own view of freed capacity allows.
const POLICY_CAPACITY_DEFER_REASONS = new Set([
  LOCAL_MODEL_CONCURRENCY_REASON_CODES.DEFER_CAPACITY,
  LOCAL_MODEL_CONCURRENCY_REASON_CODES.DEFER_MEMORY,
  LOCAL_MODEL_CONCURRENCY_REASON_CODES.DEFER_BACKPRESSURE,
]);

function buildComposedDecision(jobId, policyDecision, brokerDecision, fallbackLease, jobById) {
  const p = policyDecision ?? null;
  const b = brokerDecision ?? null;
  const job = jobById.get(jobId);
  const base = {
    jobId,
    outcome: null,
    reasonCode: null,
    detail: null,
    source: null,
    recommendation: p !== null && typeof p.recommendation === 'string' ? p.recommendation : null,
    taskClass: p !== null && typeof p.taskClass === 'string'
      ? p.taskClass
      : (job !== undefined && typeof job.taskClass === 'string' ? job.taskClass : null),
    slotId: b !== null && typeof b.slotId === 'string' ? b.slotId : null,
    leaseId: b !== null && typeof b.leaseId === 'string'
      ? b.leaseId
      : (fallbackLease !== undefined && typeof fallbackLease.leaseId === 'string' ? fallbackLease.leaseId : null),
    fencingToken: b !== null && isFiniteNumber(b.fencingToken)
      ? b.fencingToken
      : (fallbackLease !== undefined && isFiniteNumber(fallbackLease.fencingToken) ? fallbackLease.fencingToken : null),
    attempt: b !== null && isFiniteNumber(b.attempt)
      ? b.attempt
      : (fallbackLease !== undefined && isFiniteNumber(fallbackLease.attempt) ? fallbackLease.attempt : null),
    expiresAt: b !== null && isFiniteNumber(b.expiresAt)
      ? b.expiresAt
      : (fallbackLease !== undefined && isFiniteNumber(fallbackLease.expiresAt) ? fallbackLease.expiresAt : null),
    startedAt: b !== null && isFiniteNumber(b.startedAt) ? b.startedAt : null,
    priority: p !== null && isFiniteNumber(p.priority) ? p.priority : null,
    effectivePriority: p !== null && isFiniteNumber(p.effectivePriority)
      ? p.effectivePriority
      : (b !== null && isFiniteNumber(b.effectivePriority) ? b.effectivePriority : null),
    agingBoost: p !== null && isFiniteNumber(p.agingBoost)
      ? p.agingBoost
      : (b !== null && isFiniteNumber(b.agingBoost) ? b.agingBoost : null),
    waitedMs: p !== null && isFiniteNumber(p.waitedMs)
      ? p.waitedMs
      : (b !== null && isFiniteNumber(b.waitedMs) ? b.waitedMs : null),
    starved: p !== null && typeof p.starved === 'boolean'
      ? p.starved
      : (b !== null && typeof b.starved === 'boolean' ? b.starved : null),
    queueRank: p !== null && isFiniteNumber(p.queueRank) ? p.queueRank : null,
    waitPosition: p !== null && isFiniteNumber(p.waitPosition) ? p.waitPosition : null,
    queuePosition: b !== null && isFiniteNumber(b.queuePosition) ? b.queuePosition : null,
    policyOutcome: p !== null ? p.outcome : null,
    policyReasonCode: p !== null ? p.reasonCode : null,
    policyDetail: p !== null ? p.detail : null,
    brokerOutcome: b !== null ? b.outcome : null,
    brokerReasonCode: b !== null ? b.reasonCode : null,
    brokerDetail: b !== null ? b.detail : null,
    suppressedBrokerStart: false,
    suppressedBrokerContinue: false,
    suppressionReason: null,
    policyDeferredByCapacity: false,
  };

  let outcome;
  let reasonCode;
  let detail;
  let source;

  if (b === null && p === null) return null;
  if (b !== null && BROKER_TERMINAL_OUTCOMES.has(b.outcome)) {
    outcome = b.outcome;
    reasonCode = b.reasonCode;
    detail = b.detail;
    source = 'worker_broker';
  } else if (p !== null && p.outcome === 'preempt') {
    outcome = 'preempt';
    reasonCode = p.reasonCode;
    detail = p.detail;
    source = 'concurrency_policy';
  } else if (b !== null && b.outcome === 'reject') {
    outcome = 'reject';
    reasonCode = b.reasonCode;
    detail = b.detail;
    source = 'worker_broker';
  } else if (p !== null && p.outcome === 'admit') {
    if (b !== null && b.outcome === 'start') {
      outcome = 'start';
      reasonCode = b.reasonCode;
      detail = b.detail;
      source = 'worker_broker';
    } else if (b !== null && b.outcome === 'continue') {
      outcome = 'continue';
      reasonCode = b.reasonCode;
      detail = b.detail;
      source = 'worker_broker';
    } else if (b !== null) {
      outcome = 'defer';
      reasonCode = b.reasonCode;
      detail = b.detail;
      source = 'worker_broker';
    } else {
      outcome = 'defer';
      reasonCode = CONTROLLER_RC.ADMIT_WITHOUT_BROKER_DECISION;
      detail = 'broker_returned_no_decision';
      source = 'controller';
    }
  } else if (p !== null && p.outcome === 'continue') {
    if (b !== null && (b.outcome === 'start' || b.outcome === 'continue')) {
      outcome = b.outcome;
      reasonCode = b.reasonCode;
      detail = b.detail;
      source = 'worker_broker';
    } else if (b !== null) {
      outcome = 'defer';
      reasonCode = b.reasonCode;
      detail = b.detail;
      source = 'worker_broker';
    } else {
      outcome = 'defer';
      reasonCode = CONTROLLER_RC.CONTINUE_WITHOUT_LIVE_LEASE;
      detail = 'active_request_has_no_live_lease';
      source = 'controller';
    }
  } else if (p !== null && p.outcome === 'defer') {
    if (b !== null && b.outcome === 'start' && POLICY_CAPACITY_DEFER_REASONS.has(p.reasonCode)) {
      // Policy gated the job as eligible but deferred it only for capacity /
      // memory / queue depth. The broker (which assigns within the SAME
      // slotsAllowed ceiling and has already processed this tick's lifecycle
      // events) chose it, so the start is authorized.
      outcome = 'start';
      reasonCode = b.reasonCode;
      detail = b.detail;
      source = 'worker_broker';
      base.policyDeferredByCapacity = true;
    } else {
      outcome = 'defer';
      reasonCode = p.reasonCode;
      detail = p.detail;
      source = 'concurrency_policy';
      if (b !== null && b.outcome === 'start') {
        base.suppressedBrokerStart = true;
        base.suppressedBrokerContinue = false;
        base.suppressionReason = 'broker_start_suppressed_by_concurrency_policy_gate';
      } else if (b !== null && b.outcome === 'continue') {
        base.suppressedBrokerStart = false;
        base.suppressedBrokerContinue = true;
        base.suppressionReason = 'broker_continue_suppressed_by_concurrency_policy_gate';
      }
    }
  } else if (b !== null && (b.outcome === 'start' || b.outcome === 'continue')) {
    // No policy decision for a job is not an admission. Fail closed.
    outcome = 'defer';
    reasonCode = CONTROLLER_RC.ADMISSION_DECISION_MISSING;
    detail = 'no_concurrency_policy_decision_for_job';
    source = 'controller';
    if (b.outcome === 'start') base.suppressedBrokerStart = true;
    else base.suppressedBrokerContinue = true;
    base.suppressionReason = 'broker_decision_without_concurrency_policy_admission';
  } else if (b !== null) {
    outcome = b.outcome;
    reasonCode = b.reasonCode;
    detail = b.detail;
    source = 'worker_broker';
  } else {
    return null;
  }

  base.outcome = outcome;
  base.reasonCode = reasonCode;
  base.detail = detail;
  base.source = source;
  return base;
}

/**
 * Pure tick of the local-model pool controller. See the module header.
 *
 * @param {object} [input]
 * @returns {object} deeply frozen, JSON-serialisable combined plan report
 */
export function tickLocalModelPool(input = {}) {
  if (!isRecord(input)) {
    throw new LocalModelPoolControllerError('invalid_input', 'tickLocalModelPool expects an object');
  }
  const now = input.now;
  if (!isFiniteNumber(now)) {
    throw new LocalModelPoolControllerError('invalid_clock', 'now must be a finite epoch-millisecond number (injected clock)');
  }
  const policy = resolveLocalModelPoolPolicy(input.policy);

  const rawJobsInput = input.jobs === undefined ? input.requests : input.jobs;
  const rawJobs = rawJobsInput === undefined ? [] : rawJobsInput;
  if (!Array.isArray(rawJobs)) invalidInput('jobs must be an array');
  const rawSlots = input.slots === undefined ? [] : input.slots;
  if (!Array.isArray(rawSlots)) invalidInput('slots must be an array');

  const deviceId = readDeviceId(input.device);
  const modelId = readModelId(input.model);
  const prev = normalizeControllerState(input.state, deviceId, modelId);

  let effectiveLeases;
  if (input.leases === undefined) effectiveLeases = prev.leases === undefined ? [] : prev.leases;
  else effectiveLeases = input.leases;
  if (!Array.isArray(effectiveLeases)) invalidInput('leases must be an array');

  const jobById = new Map();
  for (const rawJob of rawJobs) {
    if (isRecord(rawJob) && typeof rawJob.id === 'string' && rawJob.id !== '' && !jobById.has(rawJob.id)) {
      jobById.set(rawJob.id, rawJob);
    }
  }

  // Stable slot-name order (sorted ids) used to map broker slotIds onto the
  // policy's numeric slot field when an active entry is derived from a lease.
  const slotIdOrder = [...new Set(rawSlots
    .filter((slot) => isRecord(slot) && typeof slot.id === 'string' && slot.id !== '')
    .map((slot) => slot.id))].sort(compareStrings);

  // Live leases are the occupancy source of truth. Pass 1 derives policy active
  // entries from the caller-supplied leases so the policy and broker agree
  // before any lifecycle event is processed.
  const derivedActive = derivePolicyActiveEntries(effectiveLeases, jobById, slotIdOrder, prev.admittedAtById, now);
  const policyState = {
    version: LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
    updatedAt: now,
    deviceId,
    modelId,
    active: derivedActive,
    seen: prev.seen === null ? {} : prev.seen,
  };
  const policyRequests = rawJobs.map(jobToPolicyRequest);

  // Broker policy.maxSlots is a hard ceiling for worker slots; evaluate the
  // concurrency policy under the same total ceiling so its continue/preempt
  // count can never exceed what the broker can actually hold.
  let concurrencyPolicyForPlan = policy.concurrency;
  if (policy.effectiveMaxSlots !== policy.concurrency.maxSlots) {
    try {
      concurrencyPolicyForPlan = resolveLocalModelConcurrencyPolicy({
        ...policy.concurrency,
        maxSlots: policy.effectiveMaxSlots,
      });
    } catch (error) {
      throw wrapLayerError(error, 'localModelConcurrencyPolicy.resolve');
    }
  }

  let admissionPass;
  try {
    admissionPass = planLocalModelConcurrency({
      now,
      device: input.device,
      model: input.model,
      requests: policyRequests,
      state: policyState,
      policy: concurrencyPolicyForPlan,
    });
  } catch (error) {
    throw wrapLayerError(error, 'localModelConcurrencyPolicy.plan');
  }

  const queue = {
    slotsAllowed: admissionPass.slotsAllowed,
    blocked: admissionPass.blocked === true,
    blocker: admissionPass.blocker,
    maxQueueDepth: policy.concurrency.maxQueueDepth,
  };

  let brokerPlan;
  try {
    brokerPlan = planLocalModelWorkerBroker({
      now,
      slots: rawSlots,
      queue,
      jobs: rawJobs,
      leases: effectiveLeases,
      events: input.events,
      completed: input.completed,
      state: prev.broker,
      policy: policy.broker,
    });
  } catch (error) {
    throw wrapLayerError(error, 'localModelWorkerBroker.plan');
  }

  // Pass 2: the broker's lifecycle events (completion, expiry, cancellation,
  // rejected leases) may have freed slots this tick. Re-evaluate the policy
  // with active entries derived from the input leases that SURVIVED the
  // broker's lifecycle, so a slot freed now can admit queued work on this same
  // tick. New broker assignments are deliberately not active here: the policy
  // must admit them from the queue (that is the authorization we check below).
  const inputLeaseIds = new Set();
  for (const lease of effectiveLeases) {
    if (isRecord(lease) && typeof lease.leaseId === 'string' && lease.leaseId !== '') inputLeaseIds.add(lease.leaseId);
  }
  const survivingInputLeases = brokerPlan.activeLeases.filter((lease) => inputLeaseIds.has(lease.leaseId));
  const activeAfterBrokerLifecycle = derivePolicyActiveEntries(
    survivingInputLeases, jobById, slotIdOrder, prev.admittedAtById, now,
  );
  const policyStateAfterBrokerLifecycle = {
    version: LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
    updatedAt: now,
    deviceId,
    modelId,
    active: activeAfterBrokerLifecycle,
    seen: admissionPass.state.seen,
  };
  let concurrencyPlan;
  try {
    concurrencyPlan = planLocalModelConcurrency({
      now,
      device: input.device,
      model: input.model,
      requests: policyRequests,
      state: policyStateAfterBrokerLifecycle,
      policy: concurrencyPolicyForPlan,
    });
  } catch (error) {
    throw wrapLayerError(error, 'localModelConcurrencyPolicy.plan');
  }
  if (concurrencyPlan.slotsAllowed !== admissionPass.slotsAllowed
    || concurrencyPlan.blocked !== admissionPass.blocked
    || JSON.stringify(concurrencyPlan.blocker) !== JSON.stringify(admissionPass.blocker)) {
    throw new LocalModelPoolControllerError('invariant_violation', 'concurrency admission gate changed after broker lifecycle pass');
  }

  const policyDecisionById = new Map();
  for (const decision of concurrencyPlan.decisions) policyDecisionById.set(decision.requestId, decision);
  const brokerDecisionById = new Map();
  for (const decision of brokerPlan.decisions) brokerDecisionById.set(decision.jobId, decision);
  const anyLeaseByJob = new Map();
  for (const lease of effectiveLeases) {
    if (isRecord(lease) && typeof lease.jobId === 'string' && lease.jobId !== '' && !anyLeaseByJob.has(lease.jobId)) {
      anyLeaseByJob.set(lease.jobId, lease);
    }
  }

  const allJobIds = [...new Set([...policyDecisionById.keys(), ...brokerDecisionById.keys()])].sort(compareStrings);
  const decisions = [];
  for (const jobId of allJobIds) {
    const composed = buildComposedDecision(
      jobId,
      policyDecisionById.get(jobId),
      brokerDecisionById.get(jobId),
      anyLeaseByJob.get(jobId),
      jobById,
    );
    if (composed !== null) decisions.push(composed);
  }

  const decisionByJob = new Map(decisions.map((decision) => [decision.jobId, decision]));
  const starts = decisions.filter((decision) => decision.outcome === 'start');
  const continues = decisions.filter((decision) => decision.outcome === 'continue');
  const preemptions = decisions.filter((decision) => decision.outcome === 'preempt');
  const deferred = decisions.filter((decision) => decision.outcome === 'defer');
  const rejected = decisions.filter((decision) => decision.outcome === 'reject');

  const effectiveSlotsAllowed = brokerPlan.admission.effectiveSlotsAllowed;

  // Final live leases: only composed start/continue outcomes survive. A
  // preempted lease is dropped from next state (cooperative drain), and a
  // broker start the policy did not admit never becomes a lease at all.
  const finalActiveLeases = brokerPlan.activeLeases.filter((lease) => {
    const decision = decisionByJob.get(lease.jobId);
    return decision !== undefined && (decision.outcome === 'start' || decision.outcome === 'continue');
  });

  const renewals = [];
  const suppressedRenewals = [];
  for (const renewal of brokerPlan.renewals) {
    const decision = decisionByJob.get(renewal.jobId);
    if (decision !== undefined && decision.outcome === 'continue') {
      renewals.push(renewal);
    } else {
      suppressedRenewals.push({
        ...renewal,
        outcome: 'renewal_suppressed',
        reasonCode: decision !== undefined && typeof decision.reasonCode === 'string' ? decision.reasonCode : 'renewal_suppressed_by_controller',
        detail: 'renewal_suppressed_by_composed_policy',
        composedOutcome: decision !== undefined ? decision.outcome : null,
      });
    }
  }

  const acceptedStartIds = new Set(starts.map((decision) => decision.jobId));
  const admissionOrder = brokerPlan.admissionOrder.filter((jobId) => acceptedStartIds.has(jobId));
  const counts = {
    inputJobs: rawJobs.length,
    consideredJobs: decisions.length,
    starts: starts.length,
    continues: continues.length,
    preemptions: preemptions.length,
    deferred: deferred.length,
    rejected: rejected.length,
    renewals: renewals.length,
    suppressedRenewals: suppressedRenewals.length,
    suppressedStarts: decisions.filter((decision) => decision.suppressedBrokerStart).length,
    suppressedContinues: decisions.filter((decision) => decision.suppressedBrokerContinue).length,
    startsAfterPolicyCapacityDefer: decisions.filter((decision) => decision.policyDeferredByCapacity).length,
    reclaims: brokerPlan.reclaimedLeases.length,
    retries: brokerPlan.retries.length,
    deadletters: brokerPlan.deadletters.length,
    cancellations: brokerPlan.cancellations.length,
    rejectedLeases: brokerPlan.rejectedLeases.length,
    rejectedRenewals: brokerPlan.rejectedRenewals.length,
    rejectedSlots: brokerPlan.rejectedSlots.length,
    completionsAccepted: brokerPlan.completions.accepted.length,
    completionsRejected: brokerPlan.completions.rejected.length,
    completed: decisions.filter((decision) => decision.outcome === 'completed').length,
    cancelled: decisions.filter((decision) => decision.outcome === 'cancelled').length,
    deadletter: decisions.filter((decision) => decision.outcome === 'deadletter').length,
    activeLeases: finalActiveLeases.length,
  };

  const deferredByReason = countByReason(deferred);
  const rejectedByReason = countByReason(rejected);
  const preemptedByReason = countByReason(preemptions);

  const blockers = [];
  if (concurrencyPlan.blocked === true && concurrencyPlan.blocker !== null) {
    blockers.push({
      source: 'localModelConcurrencyPolicy',
      scope: 'device',
      reasonCode: concurrencyPlan.blocker.reasonCode,
      detail: concurrencyPlan.blocker.detail,
      recommendation: concurrencyPlan.blocker.recommendation,
      upstreamReasonCode: null,
    });
  }
  const admission = brokerPlan.admission;
  if (admission.reasonCode !== null && admission.reasonCode !== undefined) {
    const duplicateOfPolicyBlocker = concurrencyPlan.blocked === true
      && admission.blockedByPlanner === true
      && admission.reasonCode === 'defer_blocked_by_planner';
    if (!duplicateOfPolicyBlocker) {
      blockers.push({
        source: 'localModelWorkerBroker',
        scope: 'worker_pool',
        reasonCode: admission.reasonCode,
        detail: admission.detail,
        recommendation: null,
        upstreamReasonCode: admission.upstreamReasonCode ?? null,
      });
    }
  }
  if (blockers.length === 0 && brokerPlan.slots.length === 0 && rawJobs.length > 0) {
    blockers.push({
      source: 'localModelWorkerBroker',
      scope: 'worker_pool',
      reasonCode: 'defer_no_valid_slot',
      detail: 'no_valid_slots',
      recommendation: null,
      upstreamReasonCode: null,
    });
  }
  const blocked = blockers.length > 0;

  // --- Composed next state (authoritative).
  const policyActiveById = new Map(concurrencyPlan.state.active.map((entry) => [entry.requestId, entry]));
  const nextActive = finalActiveLeases.map((lease) => {
    const policyEntry = policyActiveById.get(lease.jobId);
    const job = jobById.get(lease.jobId);
    const slotIndex = slotIdOrder.indexOf(lease.slotId);
    return {
      requestId: lease.jobId,
      slot: policyEntry !== undefined && Number.isInteger(policyEntry.slot)
        ? policyEntry.slot
        : (slotIndex >= 0 ? slotIndex : null),
      taskClass: policyEntry !== undefined && typeof policyEntry.taskClass === 'string'
        ? policyEntry.taskClass
        : (job !== undefined && typeof job.taskClass === 'string' ? job.taskClass : null),
      admittedAt: policyEntry !== undefined && isFiniteNumber(policyEntry.admittedAt)
        ? policyEntry.admittedAt
        : (prev.admittedAtById.get(lease.jobId) ?? now),
    };
  }).sort((a, b) => compareStrings(a.requestId, b.requestId));

  const nextConcurrencyState = {
    version: LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
    updatedAt: now,
    deviceId: concurrencyPlan.deviceId,
    modelId: concurrencyPlan.modelId,
    active: nextActive,
    seen: concurrencyPlan.state.seen,
  };
  const nextState = {
    version: LOCAL_MODEL_POOL_STATE_VERSION,
    updatedAt: now,
    deviceId: concurrencyPlan.deviceId,
    modelId: concurrencyPlan.modelId,
    concurrency: nextConcurrencyState,
    broker: brokerPlan.state,
    leases: finalActiveLeases,
  };

  // --- Fail-closed composition invariants (a violation is a controller bug,
  // and must never leak an unsafe plan).
  if (starts.length > effectiveSlotsAllowed) {
    throw new LocalModelPoolControllerError('invariant_violation', `starts (${starts.length}) exceed effectiveSlotsAllowed (${effectiveSlotsAllowed})`);
  }
  if (finalActiveLeases.length > effectiveSlotsAllowed) {
    throw new LocalModelPoolControllerError('invariant_violation', `active leases (${finalActiveLeases.length}) exceed effectiveSlotsAllowed (${effectiveSlotsAllowed})`);
  }
  if (effectiveSlotsAllowed === 0 && (starts.length > 0 || continues.length > 0)) {
    throw new LocalModelPoolControllerError('invariant_violation', 'non-zero composed activity with effectiveSlotsAllowed 0');
  }
  const startSlots = new Set();
  const startJobs = new Set();
  for (const start of starts) {
    const policyAuthorized = start.policyOutcome === 'admit'
      || start.policyOutcome === 'continue'
      || (start.policyOutcome === 'defer' && start.policyDeferredByCapacity === true);
    if (!policyAuthorized) {
      throw new LocalModelPoolControllerError('invariant_violation', `start without policy admission: ${start.jobId}`);
    }
    if (start.brokerOutcome !== 'start') {
      throw new LocalModelPoolControllerError('invariant_violation', `start without broker start: ${start.jobId}`);
    }
    if (typeof start.slotId !== 'string' || startSlots.has(start.slotId)) {
      throw new LocalModelPoolControllerError('invariant_violation', `start slot duplicated or missing: ${start.jobId}`);
    }
    if (startJobs.has(start.jobId)) {
      throw new LocalModelPoolControllerError('invariant_violation', `duplicate start job: ${start.jobId}`);
    }
    startSlots.add(start.slotId);
    startJobs.add(start.jobId);
  }
  if ((concurrencyPlan.blocked === true || concurrencyPlan.slotsAllowed === 0) && (starts.length > 0 || renewals.length > 0)) {
    throw new LocalModelPoolControllerError('invariant_violation', 'start or renewal leaked past a closed admission gate');
  }
  for (const lease of finalActiveLeases) {
    const decision = decisionByJob.get(lease.jobId);
    if (decision === undefined || (decision.outcome !== 'start' && decision.outcome !== 'continue')) {
      throw new LocalModelPoolControllerError('invariant_violation', `active lease without composed start/continue: ${lease.jobId}`);
    }
  }
  for (const renewal of renewals) {
    const decision = decisionByJob.get(renewal.jobId);
    if (decision === undefined || decision.outcome !== 'continue') {
      throw new LocalModelPoolControllerError('invariant_violation', `renewal without composed continue: ${renewal.jobId}`);
    }
  }

  const plan = {
    starts,
    continues,
    preemptions,
    deferred,
    rejected,
    renewals,
    suppressedRenewals,
    reclaims: brokerPlan.reclaimedLeases,
    retries: brokerPlan.retries,
    deadletters: brokerPlan.deadletters,
    cancellations: brokerPlan.cancellations,
    completions: brokerPlan.completions,
    rejectedLeases: brokerPlan.rejectedLeases,
    rejectedRenewals: brokerPlan.rejectedRenewals,
    rejectedSlots: brokerPlan.rejectedSlots,
    activeLeases: finalActiveLeases,
    admissionOrder,
    counts,
    reasons: {
      deferred: deferredByReason,
      rejected: rejectedByReason,
      preempted: preemptedByReason,
    },
  };

  const telemetry = {
    callerSupplied: true,
    source: 'caller_supplied_device_snapshot',
    evaluatedAt: now,
    observedAt: concurrencyPlan.telemetry.observedAt,
    architecture: concurrencyPlan.telemetry.architecture,
    measured: concurrencyPlan.telemetry.measured,
    unknown: concurrencyPlan.telemetry.unknown,
    stale: concurrencyPlan.telemetry.stale,
    staleDetail: concurrencyPlan.telemetry.staleDetail,
    evidenceSource: concurrencyPlan.evidence.source,
    policyTelemetry: concurrencyPlan.telemetry,
  };

  const provenance = {
    controller: {
      name: 'localModelPoolController',
      version: LOCAL_MODEL_POOL_CONTROLLER_VERSION,
      reportFormat: LOCAL_MODEL_POOL_REPORT_FORMAT,
      reportVersion: LOCAL_MODEL_POOL_REPORT_VERSION,
    },
    concurrencyPolicy: {
      module: 'localModelConcurrencyPolicy.js',
      reportFormat: LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT,
      reportVersion: LOCAL_MODEL_CONCURRENCY_REPORT_VERSION,
      stateVersion: LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
    },
    workerBroker: {
      module: 'localModelWorkerBroker.js',
      reportFormat: LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT,
      reportVersion: LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION,
      stateVersion: LOCAL_MODEL_WORKER_BROKER_STATE_VERSION,
    },
    telemetry: {
      source: 'caller_supplied_device_snapshot',
      observedAt: concurrencyPlan.telemetry.observedAt,
      evaluatedAt: now,
      stale: concurrencyPlan.telemetry.stale,
      staleDetail: concurrencyPlan.telemetry.staleDetail,
      measuredFields: concurrencyPlan.telemetry.measured,
      unknownFields: concurrencyPlan.telemetry.unknown,
    },
    evidence: {
      source: concurrencyPlan.evidence.source,
      testedSafeMaxConcurrent: concurrencyPlan.evidence.testedSafeMaxConcurrent,
      memoryFloorBytesDeviceB: concurrencyPlan.evidence.memoryFloorBytesDeviceB,
      minAvailableMemoryBytesObserved: concurrencyPlan.evidence.minAvailableMemoryBytesObserved,
      note: 'Static Device B w818 evidence only; not a live measurement and not a speedup claim.',
    },
  };

  const evidence = {
    scope: 'one_already_loaded_local_model_instance_shared_worker_slots',
    source: concurrencyPlan.evidence.source,
    testedSafeMaxConcurrent: concurrencyPlan.evidence.testedSafeMaxConcurrent,
    memoryFloorBytesDeviceB: concurrencyPlan.evidence.memoryFloorBytesDeviceB,
    minAvailableMemoryBytesObserved: concurrencyPlan.evidence.minAvailableMemoryBytesObserved,
    note: 'Composed policy+broker plan; static Device B w818 evidence only, no live measurement or improvement claim.',
    layers: {
      concurrency: concurrencyPlan.evidence,
      broker: brokerPlan.evidence,
    },
  };

  const limits = {
    ...concurrencyPlan.limits,
    concurrencyPolicyMaxSlots: policy.concurrency.maxSlots,
    brokerPolicyMaxSlots: policy.broker.maxSlots,
    effectiveMaxSlots: policy.effectiveMaxSlots,
    concurrencySlotsAllowed: concurrencyPlan.slotsAllowed,
    effectiveSlotsAllowed,
  };

  const report = {
    format: LOCAL_MODEL_POOL_REPORT_FORMAT,
    version: LOCAL_MODEL_POOL_REPORT_VERSION,
    now,
    scope: LOCAL_MODEL_POOL_COMPOSITION.scope,
    deviceId: concurrencyPlan.deviceId,
    modelId: concurrencyPlan.modelId,
    blocked,
    blocker: blocked ? blockers[0] : null,
    blockers,
    slotsAllowed: effectiveSlotsAllowed,
    slotsUsed: finalActiveLeases.length,
    slotsFree: Math.max(0, effectiveSlotsAllowed - finalActiveLeases.length),
    limits,
    memory: concurrencyPlan.memory,
    measuredParallelism: concurrencyPlan.measuredParallelism,
    queue: concurrencyPlan.queue,
    backpressure: brokerPlan.backpressure,
    telemetry,
    provenance,
    evidence,
    decisions,
    plan,
    counts,
    state: nextState,
    layers: {
      concurrency: concurrencyPlan,
      concurrencyAdmissionPass: admissionPass,
      broker: brokerPlan,
    },
    limitations: LOCAL_MODEL_POOL_LIMITATIONS,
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
      usesNetwork: false,
    },
    claims: {
      measuredSpeedup: null,
      concurrencySpeedupAssumed: false,
      speedupClaim: 'not_asserted',
      improvementClaim: 'not_asserted',
      workersActuallyStarted: 0,
    },
  };

  return deepFreeze(report);
}

/**
 * Convenience alias for callers that name the operation a plan rather than a
 * tick. Identical to tickLocalModelPool (same pure input/output contract).
 */
export function planLocalModelPool(input = {}) {
  return tickLocalModelPool(input);
}

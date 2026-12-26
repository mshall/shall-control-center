// localModelTaskRouter.js — PURE, deterministic, evidence-gated task router for
// heterogeneous requested tasks: local model vs queue vs escalate vs blocked.
//
// Task: DEVICE-B-LOCAL-MODEL-TASK-ROUTER · tree tree-5b69afa374319480 · w866
// Device B candidate only (local coordination evidence lives in
// reports/evidence/device-b-dev-r248-task-router/).
//
// What this module does
// ---------------------
// routeLocalModelTasks({ now, device, model, requests, quality, capacity,
//                        state, policy })
// turns a caller-supplied quality ledger report and a caller-supplied capacity
// admission into a deterministic route for each requested task:
//
//   local    — the ledger explicitly qualifies this model for this taskClass
//              at the required risk tier, the model satisfies the requested
//              capabilities/context window, dependencies are met, and a free
//              capacity slot is available.
//   queue    — quality-qualified and ready, but blocked *temporarily* by
//              capacity / memory / CI / Kiorly / thermal / power /
//              backpressure. Every queued task has a queuePosition and reason.
//   escalate — a stronger / differently qualified model is indicated: task
//              class unqualified, insufficient quality evidence, evidence tier
//              below the requested risk tier, unsupported required capability
//              or context window too small. Never routed locally.
//   blocked  — fail-closed: invalid request, unmet/unknown/cyclic dependency,
//              missing quality evidence (model_qualification_unknown), model
//              identity mismatch, missing/unusable capacity admission, unknown
//              telemetry, or missing capability/context metadata.
//
// Evidence rules (no fabrication)
// -------------------------------
//   - `quality` must be the report returned by
//     localModelQualityLedger.evaluateLocalModelQuality. It is never recomputed
//     here and no qualification is inferred from a model name, digest or task
//     class. If `quality` is missing every otherwise-routable task is blocked
//     with reason model_qualification_unknown.
//   - The quality report's `model.id` and `digest` must exactly equal the
//     selected model's identity. A mismatch blocks; it never "borrows" another
//     model's evidence.
//   - A task class must be explicitly listed in quality.qualifiedTaskClasses
//     AND its per-class bucket must be status 'qualified' with qualified:true.
//     The bucket's riskTier must equal the task class's inherent risk tier and
//     the aggregate qualifiedQualityTiers must include it. Any inconsistency
//     fails closed to escalate (quality_evidence_inconsistent).
//   - `tier` and `risk` on a request are *minimum required tiers*. The
//     effective required tier is max(task-class inherent risk, tier, risk).
//     Requesting a lower tier can never downgrade the inherent risk tier, and
//     evidence qualified at the inherent tier never qualifies a higher
//     requested tier. A low-tier request for codegen is still a high-risk
//     codegen request.
//   - A qualified bucket covers exactly its riskTier; asking for a higher
//     required tier escalates with quality_tier_insufficient.
//
// Capacity rules (supplied, not recomputed)
// -----------------------------------------
//   - `capacity` is either an already-computed
//     localModelConcurrencyPolicy.planLocalModelConcurrency report or a compact
//     admission object:
//       { blocked?, blocker? | reasonCode string, slotsAllowed, slotsUsed?,
//         slotsFree?, queue?: { saturated? }, modelId?, deviceId? }
//     `slotsFree` is the caller-supplied free-slot admission at the start of
//     this routing tick. slotsFree = min(max(0, slotsAllowed - slotsUsed),
//     supplied slotsFree). A full concurrency report can be passed unchanged.
//   - A blocked/absent/zero-slot admission can only reduce local routing. The
//     router never increases slotsAllowed and never assigns more local tasks
//     than slotsAllowed. Capacity is not recomputed and neither sibling planner
//     is called.
//   - When capacity.decisions is present (the decisions array of a full
//     concurrency plan), a pending task's explicit admit/continue outcome is
//     honoured: it already occupies a slot counted in slotsUsed, so it does
//     not spend slotsFree. Its defer/preempt reason is mapped through the
//     blocker table; an unknown outcome fails closed. Pending tasks without a
//     decision only consume slotsFree. A plan admission that would make the
//     local count exceed slotsAllowed is queued rather than over-assigned.
//   - Capacity blocker reason codes from localModelConcurrencyPolicy are
//     mapped: CI / Kiorly / memory / thermal / power / capacity / backpressure
//     block temporarily -> `queue`; unknown telemetry, ineligible device,
//     unknown model, quality-gate and invalid-request blockers -> `blocked`.
//   - A capacity queue marked saturated is treated as backpressure -> `queue`.
//   - Model/device identity fields on a supplied capacity report must match
//     the selected model / supplied device; mismatch blocks.
//
// Determinism, ordering and fairness
// ---------------------------------
//   - effectivePriority = priority + min(maxAgingBoost,
//                          floor(waitedMs / agingIntervalMs) * agingBoost)
//     where waitedMs = max(0, now - firstSeenAt) and firstSeenAt is taken from
//     state.seen[taskId].firstSeenAt (when <= now), or request.queuedAt when
//     earlier, or now. The next state.seen carries firstSeenAt so aging is
//     round-trippable across ticks. starved = waitedMs >= starvationDeadlineMs.
//   - Admission order (also queue order): effectivePriority descending, then
//     firstSeenAt ascending, then topological rank ascending, then taskId
//     ascending. It is independent of input order; decisions are emitted
//     sorted by taskId.
//   - Dependencies: dependsOn is an array of task ids. A dependency is met only
//     when listed in state.completedTaskIds, or when it is not in the request
//     set and listed there (unknown-but-completed is met). A dependency in
//     this batch that is not completed yet is unmet -> blocked; a dependency
//     absent from both the batch and completed ids -> blocked dependency_unknown;
//     cycles/self references -> blocked. A blocked dependent never consumes a
//     slot.
//   - A deterministic topological order (Kahn; ready nodes picked by effective
//     priority, firstSeenAt, taskId) is reported in topologicalOrder and its
//     rank is a tie-break after aging.
//
// What this module is NOT (by construction)
// -----------------------------------------
//   - No ambient clock, randomness, timers, filesystem, network, subprocess,
//     environment access or model calls. `now` is the explicit injected clock.
//   - Imports only pure sibling constant modules (quality-ledger task/tier
//     vocabulary and concurrency reason codes). Neither sibling planner is
//     invoked; no model, broker, worker or slot side effect happens here.
//   - Advisory only: returns an immutable route plan. It does not spawn
//     workers/subagents, load/unload a model, reserve or lease a slot, tick the
//     pool controller or broker, or change state. The caller decides and
//     drives the pool controller / broker with the returned local assignments.
//   - No speedup, throughput, latency or cost claim. measuredSpeedup is null.
//
// Report highlights (deeply frozen, JSON-serialisable, inputs untouched)
// ----------------------------------------------------------------------
//   decisions[]   per-task route + reasonCode + detail + explanation, aging
//                 fields, requiredTier, admissionRank | queuePosition,
//                 selectedModel (local only), qualityBasis, capacityBasis,
//                 blockedBy.
//   counts        requested, considered, local, queue, escalate, blocked
//   byRoute       route -> canonical taskId array
//   admissionOrder, queueOrder, topologicalOrder
//   barriers[]    aggregated non-local reasons (scope, reasonCode, count,
//                 taskIds, details)
//   routingRationale  rule/formula/gates + per-decision one-line rationale
//   quality / capacity normalized summaries of the supplied evidence
//   globalGates   active quality/identity/capacity gates (or [])
//   state         next aging / completed-id state to pass back next tick
//   advisoryOnly: true, sideEffects: false, performsModelCalls: false,
//   readsClock: false, mutatesInputs: false

import {
  LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES,
  LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS,
  LOCAL_MODEL_QUALITY_LEDGER_TIERS,
  LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT,
  LOCAL_MODEL_QUALITY_LEDGER_REPORT_VERSION,
} from './localModelQualityLedger.js';
import {
  LOCAL_MODEL_CONCURRENCY_REASON_CODES,
  LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT,
} from './localModelConcurrencyPolicy.js';

export const LOCAL_MODEL_TASK_ROUTER_VERSION = 1;
export const LOCAL_MODEL_TASK_ROUTER_REPORT_FORMAT = 'shall-local-model-task-router-plan';
export const LOCAL_MODEL_TASK_ROUTER_REPORT_VERSION = 1;
export const LOCAL_MODEL_TASK_ROUTER_STATE_VERSION = 1;
export const LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION = 1;

/** Closed task-class vocabulary; the same one the quality ledger and policy use. */
export const LOCAL_MODEL_TASK_ROUTER_TASK_CLASSES = LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES;
/** Ordered quality/evidence tiers (low < standard < high). */
export const LOCAL_MODEL_TASK_ROUTER_TIERS = LOCAL_MODEL_QUALITY_LEDGER_TIERS;
/** Per-task-class inherent risk tier (low / standard / high). */
export const LOCAL_MODEL_TASK_ROUTER_RISK_TIERS = LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS;
export const LOCAL_MODEL_TASK_ROUTER_ROUTES = Object.freeze(['local', 'queue', 'escalate', 'blocked']);

const TIER_INDEX = Object.freeze({ low: 0, standard: 1, high: 2 });
const TASK_CLASSES = LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES;
const TIERS = LOCAL_MODEL_QUALITY_LEDGER_TIERS;
const RISK_TIERS = LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS;
const CONCURRENCY_RC = LOCAL_MODEL_CONCURRENCY_REASON_CODES;

export const LOCAL_MODEL_TASK_ROUTER_REASON_CODES = deepFreeze({
  LOCAL_ADMITTED: 'local_admitted_quality_and_capacity',
  QUEUE_CAPACITY: 'queue_capacity_slots_busy',
  QUEUE_MEMORY: 'queue_memory',
  QUEUE_CI: 'queue_ci_priority',
  QUEUE_KIORLY: 'queue_kiorly_priority',
  QUEUE_BACKPRESSURE: 'queue_backpressure',
  QUEUE_THERMAL: 'queue_thermal',
  QUEUE_POWER: 'queue_power',
  ESCALATE_TASK_CLASS_UNQUALIFIED: 'task_class_unqualified',
  ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT: 'quality_evidence_insufficient',
  ESCALATE_QUALITY_EVIDENCE_INCONSISTENT: 'quality_evidence_inconsistent',
  ESCALATE_QUALITY_TIER_INSUFFICIENT: 'quality_tier_insufficient',
  ESCALATE_REQUIRED_CAPABILITY_UNSUPPORTED: 'required_capability_unsupported',
  ESCALATE_CONTEXT_WINDOW_INSUFFICIENT: 'context_window_insufficient',
  BLOCKED_MODEL_QUALIFICATION_UNKNOWN: 'model_qualification_unknown',
  BLOCKED_MODEL_IDENTITY_UNKNOWN: 'model_identity_unknown',
  BLOCKED_MODEL_IDENTITY_MISMATCH: 'model_identity_mismatch',
  BLOCKED_CAPACITY_EVIDENCE_MISSING: 'capacity_evidence_missing',
  BLOCKED_CAPACITY_MODEL_MISMATCH: 'capacity_model_mismatch',
  BLOCKED_CAPACITY_DEVICE_MISMATCH: 'capacity_device_mismatch',
  BLOCKED_CAPACITY_TELEMETRY_UNKNOWN: 'capacity_telemetry_unknown',
  BLOCKED_CAPACITY_DEVICE_NOT_ELIGIBLE: 'capacity_device_not_eligible',
  BLOCKED_CAPACITY_DEVICE_INCOMPATIBLE: 'capacity_device_incompatible',
  BLOCKED_CAPACITY_MODEL_UNKNOWN: 'capacity_model_unknown',
  BLOCKED_CAPACITY_QUALITY_GATE: 'capacity_quality_gate_blocked',
  BLOCKED_CAPACITY_INVALID_REQUEST: 'capacity_invalid_request',
  BLOCKED_CAPACITY_BLOCKED_UNKNOWN: 'capacity_blocked_unknown',
  BLOCKED_DEPENDENCY_UNMET: 'dependency_unmet',
  BLOCKED_DEPENDENCY_UNKNOWN: 'dependency_unknown',
  BLOCKED_DEPENDENCY_CYCLE: 'dependency_cycle',
  BLOCKED_INVALID_REQUEST: 'invalid_request',
  BLOCKED_CAPABILITY_EVIDENCE_MISSING: 'capability_evidence_missing',
  BLOCKED_CONTEXT_WINDOW_UNKNOWN: 'context_window_unknown',
});
const R = LOCAL_MODEL_TASK_ROUTER_REASON_CODES;

/** Conservative aging policy. Explicit overrides only; unknown keys throw. */
export const LOCAL_MODEL_TASK_ROUTER_POLICY = deepFreeze({
  policyVersion: LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION,
  agingIntervalMs: 60_000,
  agingBoost: 10,
  maxAgingBoost: 100,
  starvationDeadlineMs: 300_000,
});

const POLICY_KEYS = Object.freeze([
  'policyVersion',
  'agingIntervalMs',
  'agingBoost',
  'maxAgingBoost',
  'starvationDeadlineMs',
]);

export const LOCAL_MODEL_TASK_ROUTER_LIMITATIONS = deepFreeze([
  'advisory_route_plan_only_no_execution_and_no_slot_lease',
  'does_not_call_models_or_spawn_workers_or_signal_anything',
  'does_not_tick_or_mutate_pool_controller_or_broker_state',
  'quality_is_caller_supplied_ledger_report_not_re_evaluated_here',
  'capacity_is_caller_supplied_admission_or_precomputed_plan_not_recomputed',
  'quality_freshness_is_as_of_the_supplied_ledger_report_now',
  'missing_quality_or_capacity_fails_closed_it_is_never_fabricated',
  'no_speedup_throughput_latency_or_cost_claim',
  'dependency_completion_and_telemetry_must_be_supplied_by_the_caller',
]);

export const LOCAL_MODEL_TASK_ROUTER_COMPOSITION = deepFreeze({
  qualityEvaluator: 'localModelQualityLedger.evaluateLocalModelQuality',
  capacityPlanner: 'localModelConcurrencyPolicy.planLocalModelConcurrency',
  downstream: Object.freeze([
    'localModelPoolController.tickLocalModelPool',
    'localModelWorkerBroker.planLocalModelWorkerBroker',
  ]),
  appliesAutomatically: false,
  callerMustPassExplicitly: true,
  scope: 'route_heterogeneous_requested_tasks_to_local_queue_escalate_or_blocked',
});

export class LocalModelTaskRouterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalModelTaskRouterError';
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
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value) || Object.isFrozen(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

function invalidInput(message) {
  throw new LocalModelTaskRouterError('invalid_input', message);
}
function invalidClock(message) {
  throw new LocalModelTaskRouterError('invalid_clock', message);
}
function invalidPolicy(message) {
  throw new LocalModelTaskRouterError('invalid_policy', message);
}
function invalidState(message) {
  throw new LocalModelTaskRouterError('invalid_state', message);
}
function invalidQuality(message) {
  throw new LocalModelTaskRouterError('invalid_quality', message);
}
function invalidCapacity(message) {
  throw new LocalModelTaskRouterError('invalid_capacity', message);
}

/**
 * Resolve explicit policy overrides against the conservative default. Unknown
 * keys and out-of-range values throw LocalModelTaskRouterError invalid_policy.
 */
export function resolveLocalModelTaskRouterPolicy(overrides) {
  if (overrides === undefined || overrides === null) return LOCAL_MODEL_TASK_ROUTER_POLICY;
  if (!isRecord(overrides)) invalidPolicy('policy must be a plain object');
  const unknown = Object.keys(overrides).filter((key) => !POLICY_KEYS.includes(key));
  if (unknown.length > 0) invalidPolicy(`unknown policy key(s): ${unknown.sort(compareStrings).join(', ')}`);
  const merged = { ...LOCAL_MODEL_TASK_ROUTER_POLICY };
  for (const key of POLICY_KEYS) {
    if (overrides[key] !== undefined) merged[key] = overrides[key];
  }
  if (merged.policyVersion !== LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION) {
    invalidPolicy(`policyVersion must be ${LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION}`);
  }
  if (!isFiniteNumber(merged.agingIntervalMs) || merged.agingIntervalMs <= 0) {
    invalidPolicy('agingIntervalMs must be a finite number > 0');
  }
  if (!isFiniteNumber(merged.agingBoost) || merged.agingBoost < 0) {
    invalidPolicy('agingBoost must be a finite number >= 0');
  }
  if (!isFiniteNumber(merged.maxAgingBoost) || merged.maxAgingBoost < 0) {
    invalidPolicy('maxAgingBoost must be a finite number >= 0');
  }
  if (!isFiniteNumber(merged.starvationDeadlineMs) || merged.starvationDeadlineMs < 0) {
    invalidPolicy('starvationDeadlineMs must be a finite number >= 0');
  }
  return deepFreeze({ ...merged });
}

function readState(raw) {
  const seen = new Map();
  const completed = new Set();
  if (raw === undefined || raw === null) return { seen, completedTaskIds: completed };
  if (!isRecord(raw)) invalidState('state must be a plain object when provided');
  if (raw.version !== undefined && raw.version !== LOCAL_MODEL_TASK_ROUTER_STATE_VERSION) {
    invalidState(`state.version must be ${LOCAL_MODEL_TASK_ROUTER_STATE_VERSION}`);
  }
  if (raw.seen !== undefined && raw.seen !== null) {
    if (!isRecord(raw.seen)) invalidState('state.seen must be a plain object');
    for (const [id, value] of Object.entries(raw.seen)) {
      if (typeof id !== 'string' || id.trim() === '') continue;
      if (!isRecord(value) || !isFiniteNumber(value.firstSeenAt)) continue;
      seen.set(id, value.firstSeenAt);
    }
  }
  if (raw.completedTaskIds !== undefined && raw.completedTaskIds !== null) {
    if (!Array.isArray(raw.completedTaskIds)) invalidState('state.completedTaskIds must be an array');
    for (const id of raw.completedTaskIds) {
      if (typeof id !== 'string' || id.trim() === '') invalidState('state.completedTaskIds must contain non-empty strings');
      completed.add(id.trim());
    }
  }
  return { seen, completedTaskIds: completed };
}

function readModelIdentity(raw) {
  if (!isRecord(raw)) return { valid: false, id: null, digest: null, raw: null };
  if (typeof raw.id !== 'string' || raw.id.trim() === '') {
    return { valid: false, id: null, digest: null, raw };
  }
  const id = raw.id.trim();
  let digest = null;
  for (const key of ['digest', 'version']) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      invalidInput(`model.${key} must be a non-empty string when provided`);
    }
    const trimmed = value.trim();
    if (digest !== null && digest !== trimmed) invalidInput('model.digest and model.version disagree');
    digest = trimmed;
  }
  return { valid: true, id, digest, raw };
}

function readQuality(raw) {
  if (!isRecord(raw)) invalidQuality('quality must be a plain object when provided');
  if (raw.format !== LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT) {
    invalidQuality(`quality.format must be ${LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT}`);
  }
  if (raw.version !== undefined && raw.version !== LOCAL_MODEL_QUALITY_LEDGER_REPORT_VERSION) {
    invalidQuality(`quality.version must be ${LOCAL_MODEL_QUALITY_LEDGER_REPORT_VERSION}`);
  }
  const qm = raw.model;
  if (!isRecord(qm) || typeof qm.id !== 'string' || qm.id.trim() === '') {
    invalidQuality('quality.model.id must be a non-empty string');
  }
  let qdigest = null;
  if (qm.digest !== undefined && qm.digest !== null) {
    if (typeof qm.digest !== 'string' || qm.digest.trim() === '') invalidQuality('quality.model.digest must be a string or null');
    qdigest = qm.digest.trim();
  }
  if (!Array.isArray(raw.classes)) invalidQuality('quality.classes must be an array');
  const buckets = new Map();
  for (const bucket of raw.classes) {
    if (!isRecord(bucket) || typeof bucket.taskClass !== 'string' || !TASK_CLASSES.includes(bucket.taskClass)) {
      invalidQuality('quality.classes contains a bucket with an unknown taskClass');
    }
    if (buckets.has(bucket.taskClass)) invalidQuality(`quality.classes contains a duplicate bucket for ${bucket.taskClass}`);
    if (
      typeof bucket.qualified !== 'boolean' ||
      typeof bucket.status !== 'string' ||
      typeof bucket.riskTier !== 'string' ||
      !TIERS.includes(bucket.riskTier)
    ) {
      invalidQuality(`quality bucket for ${bucket.taskClass} is malformed`);
    }
    buckets.set(bucket.taskClass, bucket);
  }
  if (buckets.size !== TASK_CLASSES.length) invalidQuality('quality.classes must contain one bucket for every task class');
  if (!Array.isArray(raw.qualifiedTaskClasses)) invalidQuality('quality.qualifiedTaskClasses must be an array');
  for (const taskClass of raw.qualifiedTaskClasses) {
    if (typeof taskClass !== 'string' || !TASK_CLASSES.includes(taskClass)) {
      invalidQuality('quality.qualifiedTaskClasses contains an unknown task class');
    }
  }
  if (!Array.isArray(raw.qualifiedQualityTiers)) invalidQuality('quality.qualifiedQualityTiers must be an array');
  for (const tier of raw.qualifiedQualityTiers) {
    if (typeof tier !== 'string' || !TIERS.includes(tier)) invalidQuality('quality.qualifiedQualityTiers contains an unknown tier');
  }
  return {
    format: raw.format,
    now: isFiniteNumber(raw.now) ? raw.now : null,
    model: { id: qm.id.trim(), digest: qdigest },
    buckets,
    qualifiedTaskClasses: new Set(raw.qualifiedTaskClasses),
    qualifiedQualityTiers: new Set(raw.qualifiedQualityTiers),
    qualifiedTaskClassList: [...new Set(raw.qualifiedTaskClasses)].sort(compareStrings),
    qualifiedQualityTierList: TIERS.filter((tier) => raw.qualifiedQualityTiers.includes(tier)),
  };
}

function readCapacity(raw) {
  if (!isRecord(raw)) invalidCapacity('capacity must be a plain object when provided');
  if (raw.format !== undefined && raw.format !== null && raw.format !== LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT) {
    invalidCapacity(`capacity.format must be ${LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT} when provided`);
  }
  let blocker = null;
  if (raw.blocker !== undefined && raw.blocker !== null) {
    if (typeof raw.blocker === 'string' && raw.blocker.trim() !== '') {
      blocker = { reasonCode: raw.blocker.trim(), detail: null };
    } else if (isRecord(raw.blocker) && typeof raw.blocker.reasonCode === 'string' && raw.blocker.reasonCode.trim() !== '') {
      blocker = {
        reasonCode: raw.blocker.reasonCode.trim(),
        detail: typeof raw.blocker.detail === 'string' ? raw.blocker.detail : null,
      };
    } else {
      invalidCapacity('capacity.blocker must be a non-empty reasonCode string or object with reasonCode');
    }
  }
  const blocked = raw.blocked === true || blocker !== null;
  if (blocked && blocker === null) blocker = { reasonCode: 'capacity_blocked_without_reason', detail: null };

  let slotsAllowed = 0;
  if (raw.slotsAllowed === undefined || raw.slotsAllowed === null) {
    if (!blocked) invalidCapacity('capacity.slotsAllowed is required when not blocked');
  } else if (!isNonNegativeInteger(raw.slotsAllowed)) {
    invalidCapacity('capacity.slotsAllowed must be a non-negative integer');
  } else {
    slotsAllowed = raw.slotsAllowed;
  }

  let slotsUsed = 0;
  if (raw.slotsUsed !== undefined && raw.slotsUsed !== null) {
    if (!isNonNegativeInteger(raw.slotsUsed)) invalidCapacity('capacity.slotsUsed must be a non-negative integer');
    slotsUsed = raw.slotsUsed;
  }

  let computedFree = Math.max(0, slotsAllowed - slotsUsed);
  if (raw.slotsFree !== undefined && raw.slotsFree !== null) {
    if (!isNonNegativeInteger(raw.slotsFree)) invalidCapacity('capacity.slotsFree must be a non-negative integer');
    computedFree = Math.min(computedFree, raw.slotsFree);
  }

  let modelId = null;
  if (raw.modelId !== undefined && raw.modelId !== null) {
    if (typeof raw.modelId !== 'string' || raw.modelId.trim() === '') invalidCapacity('capacity.modelId must be a non-empty string when provided');
    modelId = raw.modelId.trim();
  }
  let deviceId = null;
  if (raw.deviceId !== undefined && raw.deviceId !== null) {
    if (typeof raw.deviceId !== 'string' || raw.deviceId.trim() === '') invalidCapacity('capacity.deviceId must be a non-empty string when provided');
    deviceId = raw.deviceId.trim();
  }
  const saturated = isRecord(raw.queue) && raw.queue.saturated === true;

  // Optional per-request capacity decisions from a full
  // localModelConcurrencyPolicy report. They let the router honour an
  // already-computed admission for the same task ids (outcome admit/continue)
  // and the policy's own per-request defer/preempt reasons. Records without a
  // requestId (other report shapes) are ignored so a report envelope can still
  // be used for its slot counts.
  let decisions = null;
  if (raw.decisions !== undefined && raw.decisions !== null) {
    if (!Array.isArray(raw.decisions)) invalidCapacity('capacity.decisions must be an array when provided');
    const parsed = new Map();
    for (const item of raw.decisions) {
      if (!isRecord(item) || typeof item.requestId !== 'string' || item.requestId.trim() === '') continue;
      const requestId = item.requestId.trim();
      if (parsed.has(requestId)) invalidCapacity(`capacity.decisions contains a duplicate requestId: ${requestId}`);
      parsed.set(requestId, {
        outcome: typeof item.outcome === 'string' ? item.outcome : 'invalid',
        reasonCode: typeof item.reasonCode === 'string' ? item.reasonCode : null,
        detail: typeof item.detail === 'string' ? item.detail : null,
      });
    }
    if (parsed.size > 0) decisions = parsed;
  }

  return {
    format: raw.format ?? null,
    blocked,
    blocker,
    slotsAllowed,
    slotsUsed,
    slotsFree: computedFree,
    saturated,
    modelId,
    deviceId,
    decisions,
  };
}

const CAPACITY_BLOCKER_ROUTES = Object.freeze({
  [CONCURRENCY_RC.DEFER_CI]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_CI }),
  [CONCURRENCY_RC.DEFER_KIORLY]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_KIORLY }),
  [CONCURRENCY_RC.DEFER_MEMORY]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_MEMORY }),
  [CONCURRENCY_RC.DEFER_THERMAL]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_THERMAL }),
  [CONCURRENCY_RC.DEFER_POWER]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_POWER }),
  [CONCURRENCY_RC.DEFER_CAPACITY]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_CAPACITY }),
  [CONCURRENCY_RC.DEFER_BACKPRESSURE]: Object.freeze({ route: 'queue', reasonCode: R.QUEUE_BACKPRESSURE }),
  [CONCURRENCY_RC.DEFER_UNKNOWN_TELEMETRY]: Object.freeze({ route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_TELEMETRY_UNKNOWN }),
  [CONCURRENCY_RC.DEFER_DEVICE_NOT_ELIGIBLE]: Object.freeze({ route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_DEVICE_NOT_ELIGIBLE }),
  [CONCURRENCY_RC.DEFER_INCOMPATIBLE]: Object.freeze({ route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_DEVICE_INCOMPATIBLE }),
  [CONCURRENCY_RC.DEFER_UNKNOWN_MODEL]: Object.freeze({ route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_MODEL_UNKNOWN }),
  [CONCURRENCY_RC.DEFER_MODEL_QUALITY]: Object.freeze({ route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_QUALITY_GATE }),
  [CONCURRENCY_RC.DEFER_INVALID_REQUEST]: Object.freeze({ route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_INVALID_REQUEST }),
});

function mapCapacityBlocker(blocker) {
  const mapped = CAPACITY_BLOCKER_ROUTES[blocker.reasonCode];
  if (mapped === undefined) {
    const suffix = blocker.detail === null ? '' : `;${blocker.detail}`;
    return {
      route: 'blocked',
      reasonCode: R.BLOCKED_CAPACITY_BLOCKED_UNKNOWN,
      detail: `unmapped_capacity_blocker:${blocker.reasonCode}${suffix}`,
    };
  }
  return {
    route: mapped.route,
    reasonCode: mapped.reasonCode,
    detail: blocker.detail !== null ? blocker.detail : blocker.reasonCode,
  };
}

const RECOMMENDATION_BY_REASON = Object.freeze({
  [R.LOCAL_ADMITTED]: 'handoff_local_assignment_to_pool_controller',
  [R.QUEUE_CAPACITY]: 'retry_when_slot_frees',
  [R.QUEUE_MEMORY]: 'retry_with_more_free_memory',
  [R.QUEUE_CI]: 'retry_when_ci_idle',
  [R.QUEUE_KIORLY]: 'retry_when_kiorly_yields',
  [R.QUEUE_BACKPRESSURE]: 'retry_later',
  [R.QUEUE_THERMAL]: 'retry_when_thermal_nominal',
  [R.QUEUE_POWER]: 'retry_on_ac_power',
  [R.ESCALATE_TASK_CLASS_UNQUALIFIED]: 'escalate_to_stronger_model',
  [R.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT]: 'escalate_to_stronger_model_or_gather_evidence',
  [R.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT]: 'repair_quality_evidence',
  [R.ESCALATE_QUALITY_TIER_INSUFFICIENT]: 'escalate_to_higher_tier_qualified_model',
  [R.ESCALATE_REQUIRED_CAPABILITY_UNSUPPORTED]: 'escalate_to_capable_model',
  [R.ESCALATE_CONTEXT_WINDOW_INSUFFICIENT]: 'escalate_to_larger_context_model',
  [R.BLOCKED_MODEL_QUALIFICATION_UNKNOWN]: 'supply_quality_ledger_evidence',
  [R.BLOCKED_MODEL_IDENTITY_UNKNOWN]: 'supply_selected_model_identity',
  [R.BLOCKED_MODEL_IDENTITY_MISMATCH]: 'supply_quality_ledger_for_selected_model',
  [R.BLOCKED_CAPACITY_EVIDENCE_MISSING]: 'supply_capacity_admission',
  [R.BLOCKED_CAPACITY_MODEL_MISMATCH]: 'supply_capacity_for_selected_model',
  [R.BLOCKED_CAPACITY_DEVICE_MISMATCH]: 'supply_capacity_for_selected_device',
  [R.BLOCKED_CAPACITY_TELEMETRY_UNKNOWN]: 'supply_fresh_device_telemetry',
  [R.BLOCKED_CAPACITY_DEVICE_NOT_ELIGIBLE]: 'use_eligible_device',
  [R.BLOCKED_CAPACITY_DEVICE_INCOMPATIBLE]: 'use_compatible_device',
  [R.BLOCKED_CAPACITY_MODEL_UNKNOWN]: 'supply_model_memory_metadata',
  [R.BLOCKED_CAPACITY_QUALITY_GATE]: 'repair_capacity_quality_gate',
  [R.BLOCKED_CAPACITY_INVALID_REQUEST]: 'fix_capacity_plan_requests',
  [R.BLOCKED_CAPACITY_BLOCKED_UNKNOWN]: 'resolve_capacity_blocker',
  [R.BLOCKED_DEPENDENCY_UNMET]: 'wait_for_dependencies',
  [R.BLOCKED_DEPENDENCY_UNKNOWN]: 'supply_completed_dependency_or_request_it',
  [R.BLOCKED_DEPENDENCY_CYCLE]: 'fix_dependency_graph',
  [R.BLOCKED_INVALID_REQUEST]: 'fix_request',
  [R.BLOCKED_CAPABILITY_EVIDENCE_MISSING]: 'supply_model_capability_metadata',
  [R.BLOCKED_CONTEXT_WINDOW_UNKNOWN]: 'supply_model_context_window',
});

const BLOCKED_PREFIX = Object.freeze([
  'model_qualification_unknown',
  'model_identity_unknown',
  'model_identity_mismatch',
  'task_class_unqualified',
  'quality_evidence_insufficient',
  'quality_evidence_inconsistent',
  'quality_tier_insufficient',
]);

function scopeForReason(reasonCode) {
  if (reasonCode === R.LOCAL_ADMITTED) return 'local';
  if (reasonCode.startsWith('queue_')) return 'capacity';
  if (reasonCode.startsWith('capacity_')) return 'capacity';
  if (reasonCode.startsWith('dependency_')) return 'dependency';
  if (reasonCode.startsWith('context_window') || reasonCode === R.ESCALATE_CONTEXT_WINDOW_INSUFFICIENT) return 'context';
  if (reasonCode.startsWith('required_capability') || reasonCode.startsWith('capability_')) return 'capability';
  if (reasonCode === R.BLOCKED_INVALID_REQUEST) return 'request';
  if (BLOCKED_PREFIX.includes(reasonCode)) return 'quality';
  return 'other';
}

function addInvalidReason(list, reason) {
  if (!list.includes(reason)) list.push(reason);
}

function parseRequest(taskId, raw) {
  const invalidReasons = [];

  let taskClass = null;
  if (typeof raw.taskClass === 'string' && TASK_CLASSES.includes(raw.taskClass.trim())) {
    taskClass = raw.taskClass.trim();
  } else if (raw.taskClass === undefined || raw.taskClass === null) {
    addInvalidReason(invalidReasons, 'task_class_missing');
  } else {
    addInvalidReason(invalidReasons, 'task_class_unknown_or_invalid');
  }

  let requestedTier = null;
  if (raw.tier !== undefined && raw.tier !== null) {
    if (typeof raw.tier === 'string' && TIERS.includes(raw.tier)) requestedTier = raw.tier;
    else addInvalidReason(invalidReasons, 'tier_invalid');
  }

  let requestedRisk = null;
  if (raw.risk !== undefined && raw.risk !== null) {
    if (typeof raw.risk === 'string' && TIERS.includes(raw.risk)) requestedRisk = raw.risk;
    else addInvalidReason(invalidReasons, 'risk_invalid');
  }

  let priority = null;
  if (isFiniteNumber(raw.priority)) priority = raw.priority;
  else addInvalidReason(invalidReasons, 'priority_missing_or_invalid');

  let ownerId = null;
  if (raw.ownerId !== undefined && raw.ownerId !== null) {
    if (typeof raw.ownerId === 'string' && raw.ownerId.trim() !== '') ownerId = raw.ownerId.trim();
    else addInvalidReason(invalidReasons, 'ownerId_invalid');
  }

  let queuedAt = null;
  if (raw.queuedAt !== undefined && raw.queuedAt !== null) {
    if (isFiniteNumber(raw.queuedAt)) queuedAt = raw.queuedAt;
    else addInvalidReason(invalidReasons, 'queuedAt_invalid');
  }

  const dependsOn = [];
  if (raw.dependsOn !== undefined && raw.dependsOn !== null) {
    if (!Array.isArray(raw.dependsOn)) {
      addInvalidReason(invalidReasons, 'dependsOn_invalid');
    } else {
      const seenDeps = new Set();
      for (const dep of raw.dependsOn) {
        if (typeof dep !== 'string' || dep.trim() === '') {
          addInvalidReason(invalidReasons, 'dependsOn_entry_invalid');
          continue;
        }
        const trimmed = dep.trim();
        if (seenDeps.has(trimmed)) continue;
        seenDeps.add(trimmed);
        if (trimmed === taskId) addInvalidReason(invalidReasons, 'dependency_self_reference');
        dependsOn.push(trimmed);
      }
    }
  }
  dependsOn.sort(compareStrings);

  const requiredCapabilities = [];
  if (raw.requiredCapabilities !== undefined && raw.requiredCapabilities !== null) {
    if (!Array.isArray(raw.requiredCapabilities)) {
      addInvalidReason(invalidReasons, 'requiredCapabilities_invalid');
    } else {
      const seenCaps = new Set();
      for (const cap of raw.requiredCapabilities) {
        if (typeof cap !== 'string' || cap.trim() === '') {
          addInvalidReason(invalidReasons, 'requiredCapabilities_entry_invalid');
          continue;
        }
        const trimmed = cap.trim();
        if (seenCaps.has(trimmed)) continue;
        seenCaps.add(trimmed);
        requiredCapabilities.push(trimmed);
      }
    }
  }
  requiredCapabilities.sort(compareStrings);

  let contextTokens = null;
  if (raw.contextTokens !== undefined && raw.contextTokens !== null) {
    if (isPositiveInteger(raw.contextTokens)) contextTokens = raw.contextTokens;
    else addInvalidReason(invalidReasons, 'contextTokens_invalid');
  }

  return {
    taskId,
    taskClass,
    requestedTier,
    requestedRisk,
    priority,
    ownerId,
    queuedAt,
    dependsOn,
    requiredCapabilities,
    contextTokens,
    invalidReasons,
  };
}

function readRequests(rawRequests) {
  if (!Array.isArray(rawRequests)) invalidInput('requests must be an array');
  const seenIds = new Set();
  const entries = [];
  for (let i = 0; i < rawRequests.length; i += 1) {
    const raw = rawRequests[i];
    if (!isRecord(raw)) invalidInput(`requests[${i}] must be a plain object`);
    if (typeof raw.taskId !== 'string' || raw.taskId.trim() === '') {
      invalidInput(`requests[${i}].taskId must be a non-empty string`);
    }
    const taskId = raw.taskId.trim();
    if (seenIds.has(taskId)) invalidInput(`duplicate taskId: ${taskId}`);
    seenIds.add(taskId);
    entries.push({ taskId, raw });
  }
  entries.sort((a, b) => compareStrings(a.taskId, b.taskId));
  return entries.map(({ taskId, raw }) => parseRequest(taskId, raw));
}

function requiredTierForTask(task) {
  if (task.taskClass === null) return null;
  let index = TIER_INDEX[RISK_TIERS[task.taskClass]];
  if (task.requestedTier !== null) index = Math.max(index, TIER_INDEX[task.requestedTier]);
  if (task.requestedRisk !== null) index = Math.max(index, TIER_INDEX[task.requestedRisk]);
  return TIERS[index];
}

function qualityBasisFor(bucket) {
  if (bucket === undefined || bucket === null) return null;
  return {
    status: typeof bucket.status === 'string' ? bucket.status : null,
    qualified: bucket.qualified === true,
    riskTier: typeof bucket.riskTier === 'string' ? bucket.riskTier : null,
    passed: isFiniteNumber(bucket.passed) ? bucket.passed : null,
    total: isFiniteNumber(bucket.total) ? bucket.total : null,
    passRatePpm: isFiniteNumber(bucket.passRatePpm) ? bucket.passRatePpm : null,
    observationCount: isFiniteNumber(bucket.observationCount) ? bucket.observationCount : null,
    requiredSamplesMet: bucket.requiredSamplesMet === true,
  };
}

function qualityGlobalGate(quality, modelInfo) {
  if (quality === null) {
    return {
      scope: 'quality',
      reasonCode: R.BLOCKED_MODEL_QUALIFICATION_UNKNOWN,
      detail: 'quality_evidence_missing',
    };
  }
  if (!modelInfo.valid) {
    return {
      scope: 'quality',
      reasonCode: R.BLOCKED_MODEL_IDENTITY_UNKNOWN,
      detail: 'selected_model_identity_unknown',
    };
  }
  if (quality.model.id !== modelInfo.id) {
    return {
      scope: 'quality',
      reasonCode: R.BLOCKED_MODEL_IDENTITY_MISMATCH,
      detail: `quality_model_id=${quality.model.id};selected_model_id=${modelInfo.id}`,
    };
  }
  if ((quality.model.digest ?? null) !== (modelInfo.digest ?? null)) {
    return {
      scope: 'quality',
      reasonCode: R.BLOCKED_MODEL_IDENTITY_MISMATCH,
      detail: `quality_model_digest=${quality.model.digest ?? 'null'};selected_model_digest=${modelInfo.digest ?? 'null'}`,
    };
  }
  return null;
}

function evaluateTaskQualityGate(task, quality) {
  const bucket = quality.buckets.get(task.taskClass);
  const inherentRiskTier = RISK_TIERS[task.taskClass];
  if (bucket === undefined) {
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT,
      detail: 'no_quality_bucket_for_task_class',
      bucket: null,
    };
  }
  const listed = quality.qualifiedTaskClasses.has(task.taskClass);
  const qualified = bucket.qualified === true;
  const statusQualified = bucket.status === 'qualified';
  if (!qualified || !statusQualified || !listed) {
    const consistent = qualified === statusQualified && qualified === listed;
    if (!consistent) {
      return {
        route: 'escalate',
        reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT,
        detail: `bucket_qualified=${qualified};bucket_status=${bucket.status};listed_as_qualified=${listed}`,
        bucket,
      };
    }
    if (bucket.status === 'unqualified') {
      const reasons = Array.isArray(bucket.reasonCodes) ? bucket.reasonCodes.join(',') : 'none';
      return {
        route: 'escalate',
        reasonCode: R.ESCALATE_TASK_CLASS_UNQUALIFIED,
        detail: `quality_status:unqualified;reasons:${reasons}`,
        bucket,
      };
    }
    const reasons = Array.isArray(bucket.reasonCodes) ? bucket.reasonCodes.join(',') : 'none';
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT,
      detail: `quality_status:${bucket.status};reasons:${reasons}`,
      bucket,
    };
  }
  if (bucket.riskTier !== inherentRiskTier) {
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT,
      detail: `bucket_risk_tier=${bucket.riskTier};task_class_risk_tier=${inherentRiskTier}`,
      bucket,
    };
  }
  if (!quality.qualifiedQualityTiers.has(bucket.riskTier)) {
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT,
      detail: `qualified_quality_tiers_omits_${bucket.riskTier}`,
      bucket,
    };
  }
  if (bucket.requiredSamplesMet !== true) {
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT,
      detail: 'requiredSamplesMet_not_true',
      bucket,
    };
  }
  if (!(isFiniteNumber(bucket.total) && bucket.total > 0)) {
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT,
      detail: 'qualified_bucket_total_not_positive',
      bucket,
    };
  }
  const requiredTier = requiredTierForTask(task);
  if (TIER_INDEX[requiredTier] > TIER_INDEX[bucket.riskTier]) {
    return {
      route: 'escalate',
      reasonCode: R.ESCALATE_QUALITY_TIER_INSUFFICIENT,
      detail: `evidence_tier=${bucket.riskTier};required_tier=${requiredTier}`,
      bucket,
    };
  }
  return { route: null, reasonCode: null, detail: null, bucket };
}

function evaluateCapabilityGate(task, modelRaw) {
  if (task.requiredCapabilities.length > 0) {
    const capabilities = modelRaw !== null && Array.isArray(modelRaw.capabilities)
      ? modelRaw.capabilities.filter((value) => typeof value === 'string').map((value) => value.trim())
      : null;
    if (capabilities === null) {
      return {
        route: 'blocked',
        reasonCode: R.BLOCKED_CAPABILITY_EVIDENCE_MISSING,
        detail: 'model_capabilities_not_supplied',
      };
    }
    const missing = task.requiredCapabilities.filter((cap) => !capabilities.includes(cap));
    if (missing.length > 0) {
      return {
        route: 'escalate',
        reasonCode: R.ESCALATE_REQUIRED_CAPABILITY_UNSUPPORTED,
        detail: `missing_capability:${missing.join(',')}`,
      };
    }
  }
  if (task.contextTokens !== null) {
    let window = null;
    if (modelRaw !== null && isPositiveInteger(modelRaw.contextTokens)) window = modelRaw.contextTokens;
    else if (modelRaw !== null && isPositiveInteger(modelRaw.contextTokensPerSlot)) window = modelRaw.contextTokensPerSlot;
    if (window === null) {
      return {
        route: 'blocked',
        reasonCode: R.BLOCKED_CONTEXT_WINDOW_UNKNOWN,
        detail: 'model_context_window_not_supplied',
      };
    }
    if (task.contextTokens > window) {
      return {
        route: 'escalate',
        reasonCode: R.ESCALATE_CONTEXT_WINDOW_INSUFFICIENT,
        detail: `required_context_tokens=${task.contextTokens};available_context_tokens=${window}`,
      };
    }
  }
  return null;
}

function buildTopologicalOrder(tasks, agedById) {
  const nodeIds = tasks.map((task) => task.taskId);
  const nodeSet = new Set(nodeIds);
  const edges = new Map();
  const indegree = new Map(nodeIds.map((id) => [id, 0]));
  for (const task of tasks) {
    if (task.invalidReasons.length > 0 || task.dependsOn.length === 0) continue;
    for (const dep of task.dependsOn) {
      if (!nodeSet.has(dep)) continue;
      const dependents = edges.get(dep);
      if (dependents === undefined) edges.set(dep, [task.taskId]);
      else dependents.push(task.taskId);
      indegree.set(task.taskId, (indegree.get(task.taskId) ?? 0) + 1);
    }
  }
  const compareReady = (a, b) => {
    const aa = agedById.get(a).effectivePriority ?? -Infinity;
    const bb = agedById.get(b).effectivePriority ?? -Infinity;
    if (aa !== bb) return bb - aa;
    const af = agedById.get(a).firstSeenAt;
    const bf = agedById.get(b).firstSeenAt;
    if (af !== bf) return af - bf;
    return compareStrings(a, b);
  };
  const remaining = new Set(nodeIds);
  const order = [];
  for (;;) {
    let best = null;
    for (const id of remaining) {
      if ((indegree.get(id) ?? 0) !== 0) continue;
      if (best === null || compareReady(id, best) < 0) best = id;
    }
    if (best === null) break;
    remaining.delete(best);
    order.push(best);
    const dependents = edges.get(best);
    if (dependents !== undefined) {
      for (const dependent of dependents) indegree.set(dependent, (indegree.get(dependent) ?? 0) - 1);
    }
  }
  const cycle = new Set();
  if (remaining.size > 0) {
    for (const id of [...remaining].sort(compareReady)) {
      cycle.add(id);
      order.push(id);
    }
  }
  const rank = new Map();
  for (let i = 0; i < order.length; i += 1) rank.set(order[i], i);
  return { order, rank, cycle };
}

function compareAdmission(a, b) {
  if (a.effectivePriority !== b.effectivePriority) return b.effectivePriority - a.effectivePriority;
  if (a.firstSeenAt !== b.firstSeenAt) return a.firstSeenAt - b.firstSeenAt;
  const ar = a.topologicalRank === null ? Number.MAX_SAFE_INTEGER : a.topologicalRank;
  const br = b.topologicalRank === null ? Number.MAX_SAFE_INTEGER : b.topologicalRank;
  if (ar !== br) return ar - br;
  return compareStrings(a.taskId, b.taskId);
}

function explanationFor(decision) {
  const parts = [`${decision.taskId}: ${decision.route} — ${decision.reasonCode}`];
  if (decision.detail !== null && decision.detail !== '') parts.push(`(${decision.detail})`);
  if (decision.effectivePriority !== null) {
    parts.push(
      `priority=${decision.priority}+aging=${decision.agingBoost}→effective=${decision.effectivePriority}` +
      `${decision.starved ? ';starved' : ''};waitedMs=${decision.waitedMs}`,
    );
  }
  if (decision.route === 'local') {
    parts.push(`admissionRank=${decision.admissionRank};requiredTier=${decision.requiredTier}`);
  }
  if (decision.route === 'queue') parts.push(`queuePosition=${decision.queuePosition}`);
  if (decision.blockedBy.length > 0) parts.push(`blockedBy=${decision.blockedBy.join(',')}`);
  return parts.join(';');
}

function buildBarriers(decisions, globalGates) {
  const groups = new Map();
  for (const decision of decisions) {
    if (decision.route === 'local') continue;
    const scope = scopeForReason(decision.reasonCode);
    const key = `${scope}\u0000${decision.reasonCode}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        scope,
        reasonCode: decision.reasonCode,
        count: 0,
        taskIds: [],
        details: [],
      };
      groups.set(key, group);
    }
    group.count += 1;
    group.taskIds.push(decision.taskId);
    if (decision.detail !== null && decision.detail !== '' && !group.details.includes(decision.detail)) {
      group.details.push(decision.detail);
    }
  }
  for (const gate of globalGates) {
    const scope = gate.scope;
    const key = `${scope}\u0000${gate.reasonCode}`;
    if (!groups.has(key)) {
      groups.set(key, {
        scope,
        reasonCode: gate.reasonCode,
        count: 0,
        taskIds: [],
        details: gate.detail === null ? [] : [gate.detail],
      });
    }
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      taskIds: [...group.taskIds].sort(compareStrings),
      details: [...new Set(group.details)].sort(compareStrings),
    }))
    .sort((a, b) => compareStrings(a.scope, b.scope) || compareStrings(a.reasonCode, b.reasonCode));
}

/**
 * Pure, deterministic task router. See the module header for the full contract.
 *
 * @param {object} [input]
 * @param {number} input.now       injected epoch-ms clock (finite, required)
 * @param {object} [input.device]  device descriptor; only .id is read (optional)
 * @param {object} [input.model]   selected model metadata (id, digest|version, capabilities?, contextTokens?)
 * @param {Array}  [input.requests] requested tasks
 * @param {object} [input.quality] quality-ledger report (missing → all blocked)
 * @param {object} [input.capacity] concurrency plan or compact admission object
 * @param {object} [input.state]   previous report.state (aging + completed ids)
 * @param {object} [input.policy]  aging policy overrides
 * @returns {object} deeply frozen, JSON-serialisable route plan
 */
export function routeLocalModelTasks(input = {}) {
  if (!isRecord(input)) invalidInput('routeLocalModelTasks expects an object');
  const now = input.now;
  if (!isFiniteNumber(now)) invalidClock('now must be a finite epoch-millisecond number (injected clock)');

  const policy = resolveLocalModelTaskRouterPolicy(input.policy);
  const routerState = readState(input.state);
  const tasks = readRequests(input.requests === undefined ? [] : input.requests);
  const taskIds = new Set(tasks.map((task) => task.taskId));
  const modelInfo = readModelIdentity(input.model);
  const modelRaw = modelInfo.raw;
  const deviceId = isRecord(input.device) && typeof input.device.id === 'string' && input.device.id.trim() !== ''
    ? input.device.id.trim()
    : null;
  const quality = input.quality === undefined || input.quality === null ? null : readQuality(input.quality);
  const capacity = input.capacity === undefined || input.capacity === null ? null : readCapacity(input.capacity);

  // Aging / fairness bookkeeping (deterministic, carried through state.seen).
  const agedById = new Map();
  for (const task of tasks) {
    const previous = routerState.seen.get(task.taskId);
    let firstSeenAt = previous !== undefined && previous <= now ? previous : now;
    if (task.queuedAt !== null && task.queuedAt < firstSeenAt) firstSeenAt = task.queuedAt;
    const waitedMs = Math.max(0, now - firstSeenAt);
    const steps = Math.floor(waitedMs / policy.agingIntervalMs);
    const agingBoost = Math.min(policy.maxAgingBoost, steps * policy.agingBoost);
    const effectivePriority = task.priority === null ? null : task.priority + agingBoost;
    agedById.set(task.taskId, {
      firstSeenAt,
      waitedMs,
      agingBoost,
      effectivePriority,
      starved: waitedMs >= policy.starvationDeadlineMs,
    });
  }

  const topo = buildTopologicalOrder(tasks, agedById);

  // Dependency gate (uses completed ids carried in state).
  const dependencyGateByTask = new Map();
  for (const task of tasks) {
    if (task.invalidReasons.length > 0) continue;
    if (topo.cycle.has(task.taskId)) {
      dependencyGateByTask.set(task.taskId, {
        route: 'blocked',
        reasonCode: R.BLOCKED_DEPENDENCY_CYCLE,
        detail: 'dependency_cycle',
        blockedBy: task.dependsOn.slice(),
      });
      continue;
    }
    const unknown = [];
    const unmet = [];
    for (const dep of task.dependsOn) {
      if (routerState.completedTaskIds.has(dep)) continue;
      if (taskIds.has(dep)) unmet.push(dep);
      else unknown.push(dep);
    }
    if (unknown.length > 0) {
      dependencyGateByTask.set(task.taskId, {
        route: 'blocked',
        reasonCode: R.BLOCKED_DEPENDENCY_UNKNOWN,
        detail: `unknown_dependency:${unknown.join(',')}`
          + (unmet.length > 0 ? `;unmet_dependency:${unmet.join(',')}` : ''),
        blockedBy: [...new Set([...unknown, ...unmet])].sort(compareStrings),
      });
    } else if (unmet.length > 0) {
      dependencyGateByTask.set(task.taskId, {
        route: 'blocked',
        reasonCode: R.BLOCKED_DEPENDENCY_UNMET,
        detail: `unmet_dependency:${unmet.join(',')}`,
        blockedBy: unmet.slice().sort(compareStrings),
      });
    }
  }

  const qGate = qualityGlobalGate(quality, modelInfo);

  const decisionById = new Map();
  const pending = [];

  const makeDecision = (task, extra) => {
    const age = agedById.get(task.taskId);
    const base = {
      taskId: task.taskId,
      ownerId: task.ownerId,
      taskClass: task.taskClass,
      requestedTier: task.requestedTier,
      requestedRisk: task.requestedRisk,
      requiredTier: requiredTierForTask(task),
      priority: task.priority,
      effectivePriority: age.effectivePriority,
      waitedMs: age.waitedMs,
      agingBoost: age.agingBoost,
      starved: age.starved,
      firstSeenAt: age.firstSeenAt,
      topologicalRank: topo.rank.get(task.taskId) ?? null,
      route: extra.route,
      reasonCode: extra.reasonCode,
      detail: extra.detail ?? null,
      recommendation: RECOMMENDATION_BY_REASON[extra.reasonCode] ?? null,
      admissionRank: null,
      queuePosition: null,
      selectedModel: null,
      qualityBasis: extra.qualityBasis ?? null,
      capacityBasis: extra.capacityBasis ?? null,
      blockedBy: extra.blockedBy ?? [],
      explanation: null,
    };
    decisionById.set(task.taskId, base);
    return base;
  };

  for (const task of tasks) {
    if (task.invalidReasons.length > 0) {
      makeDecision(task, {
        route: 'blocked',
        reasonCode: R.BLOCKED_INVALID_REQUEST,
        detail: task.invalidReasons.join(','),
      });
      continue;
    }
    const depGate = dependencyGateByTask.get(task.taskId);
    if (depGate !== undefined) {
      makeDecision(task, depGate);
      continue;
    }
    if (qGate !== null) {
      makeDecision(task, {
        route: 'blocked',
        reasonCode: qGate.reasonCode,
        detail: qGate.detail,
        qualityBasis: task.taskClass !== null && quality !== null ? qualityBasisFor(quality.buckets.get(task.taskClass)) : null,
      });
      continue;
    }
    const taskQuality = evaluateTaskQualityGate(task, quality);
    if (taskQuality.route !== null) {
      makeDecision(task, {
        route: taskQuality.route,
        reasonCode: taskQuality.reasonCode,
        detail: taskQuality.detail,
        qualityBasis: qualityBasisFor(taskQuality.bucket),
      });
      continue;
    }
    const capabilityGate = evaluateCapabilityGate(task, modelRaw);
    if (capabilityGate !== null) {
      makeDecision(task, {
        route: capabilityGate.route,
        reasonCode: capabilityGate.reasonCode,
        detail: capabilityGate.detail,
        qualityBasis: qualityBasisFor(taskQuality.bucket),
      });
      continue;
    }
    pending.push({ task, qualityBasis: qualityBasisFor(taskQuality.bucket) });
  }

  // Capacity admission is read from the supplied report only; never recomputed.
  const capacityFacts = capacity === null
    ? null
    : {
        slotsAllowed: capacity.slotsAllowed,
        slotsUsed: capacity.slotsUsed,
        slotsFree: capacity.slotsFree,
      };

  let capacityGlobalGate = null;
  let capacityOutcome = null; // { route: 'queue' | 'blocked', reasonCode, detail } for every pending task
  let freeSlotsForAdmission = 0;

  if (capacity === null) {
    capacityOutcome = {
      route: 'blocked',
      reasonCode: R.BLOCKED_CAPACITY_EVIDENCE_MISSING,
      detail: 'capacity_admission_missing',
    };
    capacityGlobalGate = {
      scope: 'capacity',
      reasonCode: R.BLOCKED_CAPACITY_EVIDENCE_MISSING,
      detail: 'capacity_admission_missing',
    };
  } else if (capacity.modelId !== null && capacity.modelId !== (modelInfo.id ?? null)) {
    const detail = `capacity_model_id=${capacity.modelId};selected_model_id=${modelInfo.id ?? 'unknown'}`;
    capacityOutcome = { route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_MODEL_MISMATCH, detail };
    capacityGlobalGate = { scope: 'capacity', reasonCode: R.BLOCKED_CAPACITY_MODEL_MISMATCH, detail };
  } else if (capacity.deviceId !== null && deviceId !== null && capacity.deviceId !== deviceId) {
    const detail = `capacity_device_id=${capacity.deviceId};selected_device_id=${deviceId}`;
    capacityOutcome = { route: 'blocked', reasonCode: R.BLOCKED_CAPACITY_DEVICE_MISMATCH, detail };
    capacityGlobalGate = { scope: 'capacity', reasonCode: R.BLOCKED_CAPACITY_DEVICE_MISMATCH, detail };
  } else if (capacity.blocked) {
    const mapped = mapCapacityBlocker(capacity.blocker);
    capacityOutcome = mapped;
    capacityGlobalGate = { scope: 'capacity', reasonCode: mapped.reasonCode, detail: mapped.detail };
  } else if (capacity.saturated) {
    capacityOutcome = { route: 'queue', reasonCode: R.QUEUE_BACKPRESSURE, detail: 'capacity_queue_saturated' };
  } else {
    freeSlotsForAdmission = capacity.slotsFree;
  }

  const sortedPending = pending.map((entry) => {
    // Placeholder decision: the capacity phase below assigns the final route,
    // reasonCode, detail and (for local tasks) admissionRank.
    const decision = makeDecision(entry.task, {
      route: 'queue',
      reasonCode: R.QUEUE_CAPACITY,
      detail: null,
      qualityBasis: entry.qualityBasis,
      capacityBasis: capacityFacts,
    });
    return {
      ...entry,
      decision,
      sortKey: {
        taskId: entry.task.taskId,
        effectivePriority: decision.effectivePriority,
        firstSeenAt: decision.firstSeenAt,
        topologicalRank: decision.topologicalRank,
      },
    };
  }).sort((a, b) => compareAdmission(a.sortKey, b.sortKey));

  const localDecisions = [];
  const queueDecisions = [];
  let localViaCapacityDecision = 0;
  let localViaFreeSlots = 0;

  if (sortedPending.length > 0) {
    if (capacityOutcome !== null) {
      for (const entry of sortedPending) {
        const decision = decisionById.get(entry.task.taskId);
        decision.route = capacityOutcome.route;
        decision.reasonCode = capacityOutcome.reasonCode;
        decision.detail = capacityOutcome.detail;
        decision.recommendation = RECOMMENDATION_BY_REASON[capacityOutcome.reasonCode] ?? null;
        decision.qualityBasis = entry.qualityBasis;
        decision.capacityBasis = capacityFacts;
        if (decision.route === 'queue') queueDecisions.push(decision);
      }
    } else {
      for (const entry of sortedPending) {
        const decision = decisionById.get(entry.task.taskId);
        decision.qualityBasis = entry.qualityBasis;
        decision.capacityBasis = capacityFacts;
        const capacityDecision = capacity.decisions === null
          ? undefined
          : capacity.decisions.get(entry.task.taskId);

        let local = false;
        let mapped = null;
        if (capacityDecision !== undefined) {
          if (capacityDecision.outcome === 'admit' || capacityDecision.outcome === 'continue') {
            if (localDecisions.length < capacity.slotsAllowed) {
              // Already admitted by the supplied concurrency plan; its slot is
              // included in capacity.slotsUsed, so it does not spend slotsFree.
              local = true;
            } else {
              mapped = {
                route: 'queue',
                reasonCode: R.QUEUE_CAPACITY,
                detail: `slots_allowed=${capacity.slotsAllowed};capacity_admission_would_exceed_slots_allowed`,
              };
            }
          } else if (capacityDecision.outcome === 'defer' || capacityDecision.outcome === 'preempt') {
            mapped = mapCapacityBlocker({
              reasonCode: capacityDecision.reasonCode ?? 'capacity_decision_without_reason_code',
              detail: capacityDecision.detail,
            });
          } else {
            mapped = {
              route: 'blocked',
              reasonCode: R.BLOCKED_CAPACITY_BLOCKED_UNKNOWN,
              detail: `unknown_capacity_decision_outcome:${capacityDecision.outcome}`,
            };
          }
        } else if (freeSlotsForAdmission > 0 && localDecisions.length < capacity.slotsAllowed) {
          freeSlotsForAdmission -= 1;
          local = true;
        } else {
          mapped = {
            route: 'queue',
            reasonCode: R.QUEUE_CAPACITY,
            detail: `slots_allowed=${capacity.slotsAllowed};slots_used=${capacity.slotsUsed};slots_free=0`,
          };
        }

        if (local) {
          decision.route = 'local';
          decision.reasonCode = R.LOCAL_ADMITTED;
          decision.detail = 'quality_qualified;capacity_slot_admitted';
          decision.recommendation = RECOMMENDATION_BY_REASON[R.LOCAL_ADMITTED];
          decision.selectedModel = { id: modelInfo.id, digest: modelInfo.digest };
          decision.admissionRank = localDecisions.length + 1;
          if (capacityDecision !== undefined) localViaCapacityDecision += 1;
          else localViaFreeSlots += 1;
          localDecisions.push(decision);
        } else {
          decision.route = mapped.route;
          decision.reasonCode = mapped.reasonCode;
          decision.detail = mapped.detail;
          decision.recommendation = RECOMMENDATION_BY_REASON[mapped.reasonCode] ?? null;
          if (mapped.route === 'queue') queueDecisions.push(decision);
        }
      }
    }
  }

  queueDecisions.sort((a, b) => compareAdmission(a, b));
  for (let i = 0; i < queueDecisions.length; i += 1) queueDecisions[i].queuePosition = i + 1;

  // Finalize explanations and deterministic ordering.
  const decisions = [...decisionById.values()].sort((a, b) => compareStrings(a.taskId, b.taskId));
  for (const decision of decisions) decision.explanation = explanationFor(decision);

  const counts = {
    requested: tasks.length,
    considered: decisions.length,
    local: 0,
    queue: 0,
    escalate: 0,
    blocked: 0,
  };
  const byRoute = { local: [], queue: [], escalate: [], blocked: [] };
  for (const decision of decisions) {
    counts[decision.route] += 1;
    byRoute[decision.route].push(decision.taskId);
  }

  const admissionOrder = localDecisions.map((decision) => decision.taskId);
  const queueOrder = queueDecisions.map((decision) => decision.taskId);
  const topologicalOrder = topo.order.slice();

  const globalGates = [];
  if (qGate !== null) globalGates.push({ scope: qGate.scope, reasonCode: qGate.reasonCode, detail: qGate.detail });
  else if (capacityGlobalGate !== null) globalGates.push(capacityGlobalGate);

  const barriers = buildBarriers(decisions, globalGates);

  const nextSeen = {};
  for (const task of tasks) nextSeen[task.taskId] = { firstSeenAt: agedById.get(task.taskId).firstSeenAt };
  const nextState = {
    version: LOCAL_MODEL_TASK_ROUTER_STATE_VERSION,
    updatedAt: now,
    deviceId,
    modelId: modelInfo.valid ? modelInfo.id : null,
    seen: nextSeen,
    completedTaskIds: [...routerState.completedTaskIds].sort(compareStrings),
  };

  const routingRationale = {
    rule: 'local requires explicit quality qualification + free capacity; temporary capacity blockers queue; unmet evidence escalates; malformed/missing evidence blocks',
    ageFormula: 'effectivePriority = priority + min(maxAgingBoost, floor(waitedMs / agingIntervalMs) * agingBoost); waitedMs = max(0, now - firstSeenAt)',
    orderingRule: 'effectivePriority desc, firstSeenAt asc, topologicalRank asc, taskId asc',
    assignmentRule: 'honour supplied per-task capacity decisions (admit/continue already occupy slotsUsed; defer/preempt map their reason); then admit at most capacity.slotsFree undecided tasks from the ordered candidate list; all remaining candidates queue with a queuePosition',
    gates: [
      'request shape -> invalid_request (blocked)',
      'dependency graph -> blocked unless every dependency is in state.completedTaskIds',
      'quality global gate -> model_qualification_unknown / model_identity_unknown / model_identity_mismatch (blocked)',
      'per-class quality gate -> task_class_unqualified / quality_evidence_insufficient / quality_evidence_inconsistent / quality_tier_insufficient (escalate)',
      'capability + context gate -> escalate or blocked when evidence is missing',
      'capacity gate -> queue for temporary capacity/memory/CI/Kiorly/thermal/power/backpressure blockers, blocked otherwise',
    ],
    decisions: decisions.map((decision) => decision.explanation),
  };

  const report = {
    format: LOCAL_MODEL_TASK_ROUTER_REPORT_FORMAT,
    version: LOCAL_MODEL_TASK_ROUTER_REPORT_VERSION,
    now,
    deviceId,
    model: { id: modelInfo.id, digest: modelInfo.digest },
    advisoryOnly: true,
    sideEffects: false,
    performsModelCalls: false,
    spawnsWorkers: false,
    readsClock: false,
    mutatesInputs: false,
    policy,
    counts,
    byRoute,
    decisions,
    admissionOrder,
    queueOrder,
    topologicalOrder,
    barriers,
    globalGates,
    routingRationale,
    quality: {
      provided: quality !== null,
      format: quality === null ? null : quality.format,
      evaluatedAt: quality === null ? null : quality.now,
      model: quality === null ? null : { id: quality.model.id, digest: quality.model.digest },
      qualifiedTaskClasses: quality === null ? null : quality.qualifiedTaskClassList.slice(),
      qualifiedQualityTiers: quality === null ? null : quality.qualifiedQualityTierList.slice(),
      identityMatched: quality !== null
        && modelInfo.valid
        && quality.model.id === modelInfo.id
        && (quality.model.digest ?? null) === (modelInfo.digest ?? null),
    },
    capacity: {
      provided: capacity !== null,
      format: capacity === null ? null : capacity.format,
      blocked: capacity === null ? null : capacity.blocked,
      blocker: capacity === null || capacity.blocker === null
        ? null
        : { reasonCode: capacity.blocker.reasonCode, detail: capacity.blocker.detail },
      slotsAllowed: capacity === null ? null : capacity.slotsAllowed,
      slotsUsed: capacity === null ? null : capacity.slotsUsed,
      slotsFreeAtStart: capacity === null ? null : capacity.slotsFree,
      backpressure: capacity === null ? null : capacity.saturated,
      modelId: capacity === null ? null : capacity.modelId,
      deviceId: capacity === null ? null : capacity.deviceId,
      decisionsProvided: capacity !== null && capacity.decisions !== null,
      decisionCount: capacity !== null && capacity.decisions !== null ? capacity.decisions.size : 0,
    },
    slotAccounting: {
      slotsAllowed: capacity === null ? null : capacity.slotsAllowed,
      slotsUsedAtStart: capacity === null ? null : capacity.slotsUsed,
      slotsFreeAtStart: capacity === null ? null : capacity.slotsFree,
      localAssigned: counts.local,
      localAdmittedByCapacityDecision: localViaCapacityDecision,
      localAdmittedFromFreeSlots: localViaFreeSlots,
      slotsFreeAfterAdmission: capacity === null ? null : Math.max(0, capacity.slotsFree - localViaFreeSlots),
      overAssigned: capacity === null ? null : counts.local > capacity.slotsAllowed,
    },
    state: nextState,
    limits: {
      oneModelOneDevicePerCall: true,
      maxLocalAssignments: capacity === null ? 0 : capacity.slotsFree,
      queueDepth: counts.queue,
      qualityReportNow: quality === null ? null : quality.now,
    },
    boundaries: {
      spawnsWorkers: false,
      spawnsSubagents: false,
      callsModels: false,
      performsHttp: false,
      startsTimers: false,
      readsClockOrRandomness: false,
      mutatesInputs: false,
      ticksPoolController: false,
      leasesSlots: false,
      performsActions: false,
    },
    claims: {
      measuredSpeedup: null,
      speedupClaim: 'not_asserted',
      throughputClaim: 'not_asserted',
    },
    composition: LOCAL_MODEL_TASK_ROUTER_COMPOSITION,
    limitations: LOCAL_MODEL_TASK_ROUTER_LIMITATIONS,
  };

  return deepFreeze(report);
}

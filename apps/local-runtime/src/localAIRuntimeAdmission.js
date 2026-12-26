// P0 WAVE A G1 — local-AI runtime admission coordinator (W873).
//
// This is the runtime gate adapter for local-model executions. It is NOT
// another planner: every scheduling decision is delegated to the existing pure
// modules in packages/shall-product —
//   - localModelPoolController.tickLocalModelPool (which composes
//     localModelConcurrencyPolicy.planLocalModelConcurrency for the device /
//     telemetry / capacity / quality gate and
//     localModelWorkerBroker.planLocalModelWorkerBroker for queue, fenced
//     leases, renewals, expiry and completion), and
//   - localModelQualityLedger.evaluateLocalModelQuality for task-class
//     qualification.
// The coordinator only adds what those pure planners deliberately do not own:
// process-local request/lease identity, injected clock + telemetry + quality
// sources, the caller-facing allowed/queued/deferred/blocked vocabulary,
// idempotent acquire by request id, and fail-closed mapping of every refusal.
//
// Fail closed (never silently allow):
//   - missing / stale / unknown device telemetry, CI busy, Kiorly active or
//     high priority, serious/critical thermal, battery power, memory below the
//     floor or model not fitting, CPU load per core, capacity zero;
//   - unknown / untrusted / mismatched / insufficient quality evidence for the
//     EXACT model identity + digest and task class (reasonCode
//     `model_qualification_unknown`). The w818 Device B strict oracle was 0/16
//     and stays unqualified; no model (including gpt-oss:20b from the w870
//     n=1 sample) is enabled by name or default here — only a caller-supplied
//     TRUSTED quality report / source can qualify a model.
//
// No model is called, no worker is spawned, no HTTP/socket/child process is
// created, no ambient clock or randomness is read and no timer is started by
// this module. `now`, `telemetrySnapshot` and the quality source are injected.
// State is process-local (in-memory); see §Restart below in the workstream doc.
//
// Restart / cross-process residuals (explicit, not hidden):
//   - Request registry and the pool controller state (fencing watermarks, live
//     leases) live only in this process. A restart forgets leases; another
//     process (or the app.js per-call path) is not counted by this instance.
//     Leases and quality evidence are not persisted by this adapter.
//   - Lease renewal is driven by the caller (there is no timer here). The
//     goalPromptWorker seam piggybacks renewal on the existing global-swarm
//     renewal interval; the per-call seam (app.js chat/coding model call) must
//     renew or use a TTL that covers the call.

import {
  tickLocalModelPool,
  resolveLocalModelPoolPolicy,
} from '../../../packages/shall-product/src/localModelPoolController.js';
import {
  evaluateLocalModelQuality,
  LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT,
} from '../../../packages/shall-product/src/localModelQualityLedger.js';
import {
  LOCAL_MODEL_CONCURRENCY_TASK_CLASSES,
} from '../../../packages/shall-product/src/localModelConcurrencyPolicy.js';

export const LOCAL_AI_RUNTIME_ADMISSION_VERSION = 1;
export const LOCAL_AI_RUNTIME_ADMISSION_MODES = Object.freeze(['governed', 'off']);
export const LOCAL_AI_RUNTIME_ADMISSION_MODE_ENV = 'SHALL_V7_LOCAL_AI_ADMISSION_MODE';
export const LOCAL_AI_RUNTIME_ADMISSION_DECISIONS = Object.freeze(['allowed', 'queued', 'deferred', 'blocked']);

export const LOCAL_AI_RUNTIME_ADMISSION_RETRY_DEFAULTS = Object.freeze({
  queuedMs: 500,
  deferredMs: 5000,
});

export const LOCAL_AI_RUNTIME_ADMISSION_GATE_RETRY_DEFAULTS = Object.freeze({
  baseDelayMs: 1000,
  maxDelayMs: 30000,
});

/**
 * Runtime-level reason codes. Capacity/telemetry refusals preserve the
 * upstream planner reason code (e.g. defer_ci_priority, defer_thermal,
 * defer_memory, defer_unknown_telemetry, defer_capacity_busy) so the reason is
 * directly traceable; these codes are the coordinator-owned ones.
 */
export const LOCAL_AI_RUNTIME_REASON_CODES = Object.freeze({
  ALLOWED: 'local_ai_admission_allowed',
  RENEWED: 'local_ai_lease_renewed',
  COMPLETED: 'local_ai_lease_completed',
  CANCELLED: 'local_ai_lease_cancelled',
  RELEASED: 'local_ai_lease_released',
  MODEL_QUALIFICATION_UNKNOWN: 'model_qualification_unknown',
  MODEL_MEMORY_UNKNOWN: 'model_memory_metadata_unknown',
  DEVICE_NOT_ELIGIBLE: 'device_not_eligible',
  CAPACITY_ZERO: 'capacity_zero',
  REQUEST_INVALID: 'local_ai_request_invalid',
  REQUEST_TERMINAL: 'local_ai_request_terminal',
  ADMISSION_ERROR: 'local_ai_admission_error',
  STALE_FENCING_TOKEN: 'stale_fencing_token',
  ATTEMPT_MISMATCH: 'attempt_mismatch',
  LEASE_EXPIRED: 'lease_expired',
  LEASE_UNKNOWN: 'lease_unknown',
  LEASE_CREDENTIALS_INVALID: 'lease_credentials_invalid',
  RENEWAL_REJECTED: 'lease_renewal_rejected',
  COMPLETION_REJECTED: 'lease_completion_rejected',
  CANCEL_REJECTED: 'lease_cancel_rejected',
  RELEASE_REJECTED: 'lease_release_rejected',
});

const ORC = LOCAL_AI_RUNTIME_REASON_CODES;
const CRC = LOCAL_MODEL_CONCURRENCY_TASK_CLASSES;
const TASK_CLASS_SET = new Set(CRC);
const TIERS = Object.freeze(['low', 'standard', 'high']);
const TIER_INDEX = Object.freeze({ low: 0, standard: 1, high: 2 });
const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'failed', 'deadletter']);

function runtimeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function modelDigestOf(model) {
  if (!isRecord(model)) return null;
  const raw = model.digest !== undefined && model.digest !== null ? model.digest : model.version;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

/** Keep only the model metadata the pure planners read; qualification class
 * lists supplied on the raw model object are NEVER trusted and are dropped. */
function sanitizeModel(raw) {
  if (!isRecord(raw)) return null;
  if (!isNonEmptyString(raw.id)) return null;
  const out = { id: raw.id.trim() };
  const digest = modelDigestOf(raw);
  if (digest !== null) out.digest = digest;
  for (const key of [
    'weightsBytes', 'contextTokensPerSlot', 'perSlotMemoryBytes',
    'kvBytesPerTokenPerSlot', 'workerOverheadBytesPerSlot', 'runtimeOverheadBytes',
    'measuredParallelism',
  ]) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

function lowestTier(tiers) {
  let best = null;
  for (const tier of tiers) {
    if (TIER_INDEX[tier] === undefined) continue;
    if (best === null || TIER_INDEX[tier] < TIER_INDEX[best]) best = tier;
  }
  return best;
}

function highestTier(tiers) {
  let best = null;
  for (const tier of tiers) {
    if (TIER_INDEX[tier] === undefined) continue;
    if (best === null || TIER_INDEX[tier] > TIER_INDEX[best]) best = tier;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Quality evidence (G2 boundary)
// ---------------------------------------------------------------------------
// Only a trusted caller-supplied report / injected quality source can qualify
// a model. Observations are evaluated with the existing quality ledger at the
// injected clock. Trust rules:
//   - a `qualitySource` function is server-owned injection: its return value is
//     trusted unless it explicitly says `trusted:false`;
//   - static `qualityReport` / `qualityEvidence` must carry `trusted: true`;
//   - evidence must bind the EXACT model id + digest and the qualified tiers.

function untrustedQuality(detail) {
  return { trusted: false, detail };
}

function qualificationFromLedgerReport(report, model) {
  const digest = modelDigestOf(model);
  if (!digest) return untrustedQuality('model_digest_unknown');
  const rm = isRecord(report?.model) ? report.model : null;
  if (rm === null || rm.id !== model.id) return untrustedQuality('quality_model_mismatch');
  const reportDigest = typeof rm.digest === 'string' && rm.digest !== '' ? rm.digest : null;
  if (reportDigest !== digest) return untrustedQuality('quality_model_mismatch');
  const qualifiedTaskClasses = Array.isArray(report.qualifiedTaskClasses)
    ? report.qualifiedTaskClasses.filter((taskClass) => TASK_CLASS_SET.has(taskClass))
    : [];
  const qualifiedQualityTiers = Array.isArray(report.qualifiedQualityTiers)
    ? TIERS.filter((tier) => report.qualifiedQualityTiers.includes(tier))
    : [];
  const buckets = new Map();
  if (Array.isArray(report.classes)) {
    for (const bucket of report.classes) {
      if (!isRecord(bucket) || typeof bucket.taskClass !== 'string') continue;
      const reasonList = Array.isArray(bucket.reasonCodes) ? bucket.reasonCodes : (Array.isArray(bucket.reasons) ? bucket.reasons : []);
      buckets.set(bucket.taskClass, {
        status: typeof bucket.status === 'string' ? bucket.status : null,
        reasons: reasonList.filter((r) => typeof r === 'string'),
        passed: isFiniteNumber(bucket.passed) ? bucket.passed : null,
        total: isFiniteNumber(bucket.total) ? bucket.total : null,
      });
    }
  }
  const summary = isRecord(report.summary)
    ? { passed: isFiniteNumber(report.summary.passed) ? report.summary.passed : null, total: isFiniteNumber(report.summary.total) ? report.summary.total : null }
    : null;
  return {
    trusted: true,
    source: 'quality_ledger',
    qualifiedTaskClasses,
    qualifiedQualityTiers,
    buckets,
    summary,
  };
}

function qualificationFromCompactReport(report, model) {
  const digest = modelDigestOf(model);
  if (!digest) return untrustedQuality('model_digest_unknown');
  const reportId = typeof report.modelId === 'string'
    ? report.modelId
    : (isRecord(report.model) && typeof report.model.id === 'string' ? report.model.id : null);
  const reportDigest = typeof report.modelDigest === 'string'
    ? report.modelDigest
    : (isRecord(report.model) && typeof report.model.digest === 'string' ? report.model.digest : null);
  if (reportId !== model.id) return untrustedQuality('quality_model_mismatch');
  if (reportDigest === null) return untrustedQuality('quality_digest_unbound');
  if (reportDigest !== digest) return untrustedQuality('quality_model_mismatch');
  const qualifiedTaskClasses = Array.isArray(report.qualifiedTaskClasses)
    ? report.qualifiedTaskClasses.filter((taskClass) => TASK_CLASS_SET.has(taskClass))
    : [];
  const qualifiedQualityTiers = Array.isArray(report.qualifiedQualityTiers)
    ? TIERS.filter((tier) => report.qualifiedQualityTiers.includes(tier))
    : [];
  return {
    trusted: true,
    source: 'trusted_quality_report',
    qualifiedTaskClasses,
    qualifiedQualityTiers,
    buckets: new Map(),
    summary: null,
  };
}

function qualificationFromObservations(observations, policy, now, model) {
  let report;
  try {
    report = evaluateLocalModelQuality({
      now,
      model: { id: model.id, digest: modelDigestOf(model) },
      observations,
      ...(policy !== undefined && policy !== null ? { policy } : {}),
    });
  } catch {
    return untrustedQuality('quality_ledger_error');
  }
  return qualificationFromLedgerReport(report, model);
}

function qualificationFromRaw(raw, { requireTrustFlag, now, model }, defaultPolicy) {
  if (!modelDigestOf(model)) return untrustedQuality('model_digest_unknown');
  if (raw === null || raw === undefined) return untrustedQuality('no_trusted_quality_report');
  let evidence = raw;
  let policy = defaultPolicy;
  let needTrustFlag = requireTrustFlag;
  if (isRecord(raw) && raw.format !== LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT
      && (raw.report !== undefined || raw.observations !== undefined)) {
    if (raw.trusted === false) return untrustedQuality('quality_evidence_untrusted');
    if (requireTrustFlag && raw.trusted !== true) return untrustedQuality('quality_evidence_untrusted');
    if (raw.policy !== undefined) policy = raw.policy;
    if (raw.observations !== undefined) {
      if (!Array.isArray(raw.observations)) return untrustedQuality('quality_observations_invalid');
      return qualificationFromObservations(raw.observations, policy, now, model);
    }
    // Trust was established on the wrapper; the inner report is plain data.
    needTrustFlag = false;
    evidence = raw.report;
    if (evidence === null || evidence === undefined) return untrustedQuality('no_trusted_quality_report');
  }
  if (Array.isArray(evidence)) {
    if (needTrustFlag) return untrustedQuality('quality_evidence_untrusted');
    return qualificationFromObservations(evidence, policy, now, model);
  }
  if (!isRecord(evidence)) return untrustedQuality('quality_evidence_invalid');
  if (evidence.trusted === false) return untrustedQuality('quality_evidence_untrusted');
  if (needTrustFlag && evidence.trusted !== true) return untrustedQuality('quality_evidence_untrusted');
  if (evidence.format === LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT) return qualificationFromLedgerReport(evidence, model);
  if (Array.isArray(evidence.qualifiedTaskClasses)) return qualificationFromCompactReport(evidence, model);
  return untrustedQuality('quality_evidence_unrecognized');
}

function checkTaskClassQualified(qualification, taskClass) {
  if (!qualification || qualification.trusted !== true) {
    return {
      qualified: false,
      detail: qualification?.detail ?? 'no_trusted_quality_report',
      ledgerStatus: null,
      ledgerReasons: [],
      passed: null,
      total: null,
    };
  }
  const bucket = qualification.buckets.get(taskClass) ?? null;
  const passed = bucket?.passed ?? qualification.summary?.passed ?? null;
  const total = bucket?.total ?? qualification.summary?.total ?? null;
  if (!qualification.qualifiedTaskClasses.includes(taskClass)) {
    let detail;
    if (bucket && bucket.status) {
      detail = `quality_${bucket.status}${bucket.reasons.length > 0 ? `:${bucket.reasons.join('+')}` : ''}`;
    } else if (qualification.qualifiedTaskClasses.length === 0) {
      detail = 'quality_no_qualified_task_classes';
    } else {
      detail = 'quality_task_class_not_qualified';
    }
    return {
      qualified: false,
      detail,
      ledgerStatus: bucket?.status ?? null,
      ledgerReasons: bucket?.reasons ?? [],
      passed,
      total,
    };
  }
  if (qualification.qualifiedQualityTiers.length === 0) {
    return { qualified: false, detail: 'quality_tiers_unknown', ledgerStatus: bucket?.status ?? null, ledgerReasons: bucket?.reasons ?? [], passed, total };
  }
  return { qualified: true, detail: null, ledgerStatus: bucket?.status ?? null, ledgerReasons: bucket?.reasons ?? [], passed, total };
}

// ---------------------------------------------------------------------------
// Decision helpers
// ---------------------------------------------------------------------------

function freezeLease(lease, entry, ttlMs) {
  if (!lease) return null;
  return Object.freeze({
    leaseId: lease.leaseId,
    runId: lease.jobId,
    slotId: lease.slotId,
    fencingToken: lease.fencingToken,
    attempt: lease.attempt,
    expiresAt: lease.expiresAt,
    ttlMs,
    modelId: entry?.modelId ?? null,
    deviceId: entry?.deviceId ?? null,
    taskClass: entry?.taskClass ?? null,
  });
}

function makeDecision({
  decision, reasonCode, detail = null, upstreamReasonCode = null, source = 'local_ai_runtime_admission',
  retryAfterMs = null, terminal = decision === 'blocked', requestId = null, lease = null,
  at = null, quality = null, gate = null, releasedLease = null, idempotentReplay = false, released = false,
  leaseInvalidated = false, extra = null,
}) {
  return Object.freeze({
    decision,
    allowed: decision === 'allowed',
    reasonCode,
    detail,
    upstreamReasonCode,
    source,
    retryAfterMs,
    terminal,
    requestId,
    lease,
    releasedLease,
    released,
    leaseInvalidated,
    idempotentReplay,
    quality,
    gate,
    at,
    ...(extra && typeof extra === 'object' ? extra : {}),
  });
}

function normalizeOutcome(raw) {
  if (raw === undefined || raw === null) return 'succeeded';
  const value = String(raw).trim().toLowerCase();
  if (value === 'succeeded' || value === 'success' || value === 'completed') return 'succeeded';
  if (value === 'cancelled' || value === 'canceled' || value === 'cancel') return 'cancelled';
  if (value === 'failed' || value === 'failure' || value === 'error') return 'failed';
  return null;
}

/**
 * Create the stateful runtime admission coordinator for local-model executions.
 *
 * @param {object} options
 * @param {Function|number} options.now            injected clock: () => epoch-ms
 * @param {Function|object} [options.telemetrySnapshot] ({now}) => device snapshot
 * @param {object} [options.device]                static device descriptor base
 * @param {object} [options.policy]                { concurrency?, broker? } overrides
 * @param {object} [options.model]                 default model descriptor
 * @param {Function} [options.modelResolver]       (request) => model descriptor
 * @param {Function} [options.qualitySource]       ({now, model, taskClass}) => trusted evidence
 * @param {object} [options.qualityReport]         trusted report ({trusted:true, ...})
 * @param {object} [options.qualityEvidence]       {trusted:true, report|observations, policy?}
 * @param {object} [options.qualityPolicy]         quality-ledger policy overrides
 * @param {number|Array} [options.slots]           slot count (0..4) or slot ids
 * @param {number} [options.leaseTtlMs]            lease TTL (default 60000)
 * @param {number} [options.maxLeaseTtlMs]         max lease TTL (default 600000)
 * @param {number} [options.maxAttempts]           max lease attempts per request (default 3)
 * @param {object} [options.retryAfterMs]          { queued?, deferred? }
 * @param {string} [options.defaultOwner]          owner label (default 'local-runtime')
 */
export function createLocalAIRuntimeAdmission(options = {}) {
  if (!isRecord(options)) throw runtimeError('local_ai_admission/invalid_options', 'createLocalAIRuntimeAdmission expects an options object');
  const nowSource = options.now;
  if (typeof nowSource !== 'function' && !isFiniteNumber(nowSource)) {
    throw runtimeError('local_ai_admission/invalid_clock', 'an injected now() clock (or finite epoch-ms number) is required');
  }
  const nowOption = nowSource;

  const telemetrySnapshot = options.telemetrySnapshot ?? null;
  if (telemetrySnapshot !== null && typeof telemetrySnapshot !== 'function' && !isRecord(telemetrySnapshot)) {
    throw runtimeError('local_ai_admission/invalid_telemetry', 'telemetrySnapshot must be a function, an object or null');
  }
  const deviceBase = isRecord(options.device) ? options.device : null;
  if (options.device !== undefined && options.device !== null && !isRecord(options.device)) {
    throw runtimeError('local_ai_admission/invalid_device', 'device must be an object when supplied');
  }

  const qualitySource = options.qualitySource ?? null;
  if (qualitySource !== null && typeof qualitySource !== 'function') {
    throw runtimeError('local_ai_admission/invalid_quality_source', 'qualitySource must be a function or null');
  }
  const qualityPolicy = options.qualityPolicy ?? null;
  // Static evidence: qualityEvidence first, then qualityReport shorthand.
  let staticEvidence = null;
  if (options.qualityEvidence !== undefined && options.qualityEvidence !== null) staticEvidence = options.qualityEvidence;
  else if (options.qualityReport !== undefined && options.qualityReport !== null) staticEvidence = options.qualityReport;

  const staticModelRaw = options.model ?? null;
  const modelResolver = options.modelResolver ?? null;
  if (modelResolver !== null && typeof modelResolver !== 'function') {
    throw runtimeError('local_ai_admission/invalid_model_resolver', 'modelResolver must be a function or null');
  }
  const defaultModel = sanitizeModel(staticModelRaw);

  const leaseTtlMs = options.leaseTtlMs === undefined ? 60000 : options.leaseTtlMs;
  const maxLeaseTtlMs = options.maxLeaseTtlMs === undefined ? Math.max(leaseTtlMs, 600000) : options.maxLeaseTtlMs;
  if (!isFiniteNumber(leaseTtlMs) || leaseTtlMs <= 0) throw runtimeError('local_ai_admission/invalid_ttl', 'leaseTtlMs must be a positive finite number');
  if (!isFiniteNumber(maxLeaseTtlMs) || maxLeaseTtlMs < leaseTtlMs) throw runtimeError('local_ai_admission/invalid_ttl', 'maxLeaseTtlMs must be finite and at least leaseTtlMs');

  const maxAttempts = options.maxAttempts === undefined ? 3 : options.maxAttempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 64) {
    throw runtimeError('local_ai_admission/invalid_max_attempts', 'maxAttempts must be an integer in 1..64');
  }

  const retryQueuedMs = options.retryAfterMs?.queued ?? LOCAL_AI_RUNTIME_ADMISSION_RETRY_DEFAULTS.queuedMs;
  const retryDeferredMs = options.retryAfterMs?.deferred ?? LOCAL_AI_RUNTIME_ADMISSION_RETRY_DEFAULTS.deferredMs;
  if (!isFiniteNumber(retryQueuedMs) || retryQueuedMs < 0 || !isFiniteNumber(retryDeferredMs) || retryDeferredMs < 0) {
    throw runtimeError('local_ai_admission/invalid_retry_hint', 'retryAfterMs.queued/deferred must be non-negative finite numbers');
  }
  const defaultOwner = isNonEmptyString(options.defaultOwner) ? options.defaultOwner.trim() : 'local-runtime';

  // --- Policy + slot descriptors: delegate validation to the existing pool
  // controller policy resolver. We only force the fenced lease TTLs and (when
  // the caller gave an explicit slot list/count) the broker hard ceiling.
  const rawPolicy = isRecord(options.policy) ? options.policy : {};
  if (options.policy !== undefined && options.policy !== null && !isRecord(options.policy)) {
    throw runtimeError('local_ai_admission/invalid_policy', 'policy must be an object with optional concurrency/broker overrides');
  }
  let explicitSlotIds = null;
  if (Array.isArray(options.slots)) {
    explicitSlotIds = options.slots.map((slot) => (typeof slot === 'string' ? slot : (isRecord(slot) ? slot.id : null)));
  } else if (Number.isInteger(options.slots)) {
    if (options.slots < 0 || options.slots > 4) throw runtimeError('local_ai_admission/invalid_slots', 'slots integer must be in 0..4');
    explicitSlotIds = Array.from({ length: options.slots }, (_, index) => `local-slot-${index + 1}`);
  } else if (options.slots !== undefined && options.slots !== null) {
    throw runtimeError('local_ai_admission/invalid_slots', 'slots must be an integer 0..4 or an array of slot ids');
  }
  if (explicitSlotIds !== null) {
    if (explicitSlotIds.length > 4) throw runtimeError('local_ai_admission/invalid_slots', 'at most 4 worker slots are supported (tested safe cap)');
    if (explicitSlotIds.some((id) => !isNonEmptyString(id))) throw runtimeError('local_ai_admission/invalid_slots', 'slot ids must be non-empty strings');
    if (new Set(explicitSlotIds).size !== explicitSlotIds.length) throw runtimeError('local_ai_admission/invalid_slots', 'slot ids must be unique');
  }

  let resolvedPolicy;
  let slotIds;
  try {
    const brokerOverrides = { ...(isRecord(rawPolicy.broker) ? rawPolicy.broker : {}), leaseTtlMs, maxLeaseTtlMs };
    if (explicitSlotIds !== null) brokerOverrides.maxSlots = explicitSlotIds.length;
    const candidateOverrides = {
      ...(isRecord(rawPolicy.concurrency) ? { concurrency: rawPolicy.concurrency } : {}),
      broker: brokerOverrides,
    };
    resolvedPolicy = resolveLocalModelPoolPolicy(candidateOverrides);
    slotIds = explicitSlotIds !== null
      ? explicitSlotIds.slice()
      : Array.from({ length: resolvedPolicy.effectiveMaxSlots }, (_, index) => `local-slot-${index + 1}`);
  } catch (error) {
    throw runtimeError('local_ai_admission/invalid_policy', `invalid local-model pool policy: ${error?.code ?? error?.message ?? 'error'}`);
  }
  const poolPolicy = Object.freeze({ concurrency: resolvedPolicy.concurrency, broker: resolvedPolicy.broker });

  // --- Process-local state.
  const poolStates = new Map(); // poolKey -> last pool controller state
  const poolModels = new Map(); // poolKey -> sanitized model descriptor
  const entries = new Map(); // runId -> request registry entry

  function safeNow() {
    try {
      const value = typeof nowOption === 'function' ? nowOption() : nowOption;
      return isFiniteNumber(value) ? value : null;
    } catch {
      return null;
    }
  }

  function readDevice(now) {
    let dynamic = null;
    try {
      dynamic = typeof telemetrySnapshot === 'function' ? telemetrySnapshot({ now }) : telemetrySnapshot;
    } catch {
      return { device: undefined, preReason: 'telemetry_source_error' };
    }
    if (dynamic !== null && dynamic !== undefined && !isRecord(dynamic)) {
      return { device: undefined, preReason: 'telemetry_snapshot_invalid' };
    }
    if (deviceBase === null && !isRecord(dynamic)) return { device: undefined, preReason: 'missing_telemetry' };
    const merged = { ...(deviceBase ?? {}), ...(isRecord(dynamic) ? dynamic : {}) };
    // A telemetry snapshot without its own observation timestamp is unknown,
    // not fresh: fail closed instead of inventing freshness from the clock.
    if (!isFiniteNumber(merged.observedAt)) return { device: undefined, preReason: 'missing_telemetry:observedAt' };
    return { device: merged, preReason: null };
  }

  function resolveModel(request) {
    let raw = null;
    if (modelResolver !== null) {
      raw = modelResolver(request);
    } else if (request.modelId !== undefined && request.modelId !== null) {
      if (defaultModel !== null && request.modelId === defaultModel.id) raw = defaultModel;
      else raw = null;
    } else {
      raw = defaultModel;
    }
    return sanitizeModel(raw);
  }

  function loadQualification(model, now) {
    if (qualitySource !== null) {
      let out;
      try {
        out = qualitySource({ now, model: Object.freeze({ id: model.id, digest: modelDigestOf(model) }), taskClass: null });
      } catch {
        return untrustedQuality('quality_source_error');
      }
      return qualificationFromRaw(out, { requireTrustFlag: false, now, model }, qualityPolicy);
    }
    return qualificationFromRaw(staticEvidence, { requireTrustFlag: true, now, model }, qualityPolicy);
  }

  function tickPool({ now, poolKey, device, model, qualification, events }) {
    const jobs = [];
    for (const entry of entries.values()) {
      if (entry.poolKey !== poolKey) continue;
      if (TERMINAL_STATUSES.has(entry.status)) continue;
      jobs.push({
        id: entry.runId,
        taskClass: entry.taskClass,
        priority: entry.priority,
        submittedAt: entry.submittedAt,
        requiredTier: entry.requiredTier,
        idempotencyKey: entry.idempotencyKey,
        attempts: entry.attemptsConsumed,
        maxAttempts: entry.maxAttempts,
        owner: entry.owner,
        modelId: entry.modelId,
        deviceId: entry.deviceId,
      });
    }
    const trusted = qualification && qualification.trusted === true;
    const modelForTick = {
      ...model,
      ...(trusted ? {
        qualifiedTaskClasses: qualification.qualifiedTaskClasses.slice(),
        qualifiedQualityTiers: qualification.qualifiedQualityTiers.slice(),
      } : {}),
    };
    const slotTier = trusted ? (highestTier(qualification.qualifiedQualityTiers) ?? 'low') : 'low';
    const slots = slotIds.map((id) => ({
      id,
      modelId: model.id,
      deviceId: entryDeviceIdFor(poolKey, device),
      qualityTier: slotTier,
      qualifiedTaskClasses: trusted ? qualification.qualifiedTaskClasses.slice() : [],
      status: 'idle',
    }));
    const report = tickLocalModelPool({
      now,
      device,
      model: modelForTick,
      jobs,
      slots,
      ...(events !== undefined && events !== null ? { events } : {}),
      state: poolStates.get(poolKey),
      policy: poolPolicy,
    });
    poolStates.set(poolKey, report.state);
    poolModels.set(poolKey, model);
    applyReport(report, poolKey);
    return report;
  }

  function entryDeviceIdFor(poolKey, device) {
    if (isRecord(device) && typeof device.id === 'string' && device.id !== '') return device.id;
    const sep = poolKey.indexOf('::');
    return sep > 0 ? poolKey.slice(0, sep) : null;
  }

  function applyReport(report, poolKey) {
    const liveLeaseByJob = new Map();
    for (const lease of report?.state?.leases ?? []) {
      if (isRecord(lease) && typeof lease.jobId === 'string') liveLeaseByJob.set(lease.jobId, lease);
    }
    for (const entry of entries.values()) {
      if (entry.poolKey !== poolKey) continue;
      if (TERMINAL_STATUSES.has(entry.status)) continue;
      const lease = liveLeaseByJob.get(entry.runId) ?? null;
      if (lease !== null) {
        const previousLeaseId = entry.lease?.leaseId ?? null;
        entry.lease = {
          leaseId: lease.leaseId, jobId: lease.jobId, slotId: lease.slotId,
          fencingToken: lease.fencingToken, attempt: lease.attempt, expiresAt: lease.expiresAt,
        };
        entry.invalidatedBy = null;
        // A lease the caller has not yet received through acquire()/renew()
        // (e.g. auto-started for a queued request on another method's tick) is
        // delivered as a fresh acquisition, not as an idempotent replay.
        if (previousLeaseId !== lease.leaseId) entry.leaseDelivered = false;
        entry.attemptsConsumed = Math.max(entry.attemptsConsumed, lease.attempt);
        if (entry.status === 'waiting' || entry.status === 'active') entry.status = 'active';
      } else {
        // Remember WHY an active lease disappeared (device gate closed,
        // quality lost, cooperative preemption) so a later renew by the old
        // holder is answered with that gate reason rather than a generic
        // "unknown lease". Expiry/terminal causes are deliberately not stored.
        if (entry.status === 'active') {
          const decision = (report?.decisions ?? []).find((item) => item.jobId === entry.runId) ?? null;
          if (report?.blocked === true && isRecord(report.blocker)) {
            entry.invalidatedBy = { reasonCode: report.blocker.reasonCode, detail: report.blocker.detail ?? null };
          } else if (decision !== null && decision.outcome === 'preempt') {
            entry.invalidatedBy = { reasonCode: decision.reasonCode, detail: decision.detail ?? null };
          }
          entry.status = 'waiting';
        }
        entry.lease = null;
        entry.leaseDelivered = false;
      }
    }
    for (const dead of report?.plan?.deadletters ?? []) {
      const entry = entries.get(dead.jobId);
      if (entry && entry.poolKey === poolKey && !TERMINAL_STATUSES.has(entry.status)) {
        entry.status = 'deadletter';
        entry.lease = null;
        entry.terminalReason = dead.reasonCode ?? 'deadletter';
      }
    }
  }

  function qualitySummary(qualification, check) {
    if (!check) return null;
    return Object.freeze({
      qualified: check.qualified === true,
      detail: check.detail ?? null,
      ledgerStatus: check.ledgerStatus ?? null,
      ledgerReasons: Array.isArray(check.ledgerReasons) ? Object.freeze([...check.ledgerReasons]) : Object.freeze([]),
      passed: check.passed ?? null,
      total: check.total ?? null,
      source: qualification?.trusted === true ? qualification.source : 'untrusted',
      evidenceTrusted: qualification?.trusted === true,
    });
  }

  function gateSummary(report, qualification) {
    if (!report) return null;
    return Object.freeze({
      deviceId: report.deviceId ?? null,
      modelId: report.modelId ?? null,
      blocked: report.blocked === true,
      blocker: report.blocker ? Object.freeze({ reasonCode: report.blocker.reasonCode ?? null, detail: report.blocker.detail ?? null }) : null,
      slotsAllowed: report.slotsAllowed ?? 0,
      slotsUsed: report.slotsUsed ?? 0,
      slotsFree: report.slotsFree ?? 0,
      quality: qualification ? Object.freeze({ trusted: qualification.trusted === true, source: qualification.source ?? null }) : null,
    });
  }

  function retryHint(decision) {
    if (decision === 'queued') return retryQueuedMs;
    if (decision === 'deferred') return retryDeferredMs;
    return null;
  }

  // --- Map a pool/planner refusal to the runtime decision vocabulary.
  function classifyReason(code, detail, blockedByPlanner, report) {
    const upstream = typeof code === 'string' ? code : null;
    switch (code) {
      case 'defer_ci_priority':
      case 'defer_kiorly_priority':
      case 'defer_thermal':
      case 'defer_power':
      case 'defer_unknown_telemetry':
        return { decision: 'deferred', reasonCode: code, detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_memory':
        // With an open device gate this is memory-budget slot contention;
        // with a closed gate (below floor / model does not fit) it is a
        // resource deferral.
        return { decision: blockedByPlanner ? 'deferred' : 'queued', reasonCode: 'defer_memory', detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_capacity':
        if (blockedByPlanner) {
          if (detail === 'concurrency_cap_zero') return { decision: 'blocked', reasonCode: ORC.CAPACITY_ZERO, detail, upstreamReasonCode: upstream };
          return { decision: 'deferred', reasonCode: 'defer_capacity', detail: detail ?? null, upstreamReasonCode: upstream };
        }
        return { decision: 'queued', reasonCode: 'defer_capacity', detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_backpressure':
        return { decision: 'deferred', reasonCode: 'defer_backpressure', detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_capacity_busy':
        return { decision: 'queued', reasonCode: 'defer_capacity_busy', detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_slot_unavailable':
        return { decision: 'deferred', reasonCode: 'defer_slot_unavailable', detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_device_not_eligible':
        return { decision: 'blocked', reasonCode: ORC.DEVICE_NOT_ELIGIBLE, detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_incompatible':
        return { decision: 'blocked', reasonCode: 'defer_incompatible', detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_unknown_model':
        return { decision: 'blocked', reasonCode: ORC.MODEL_MEMORY_UNKNOWN, detail: detail ?? null, upstreamReasonCode: upstream };
      case 'defer_model_quality':
      case 'defer_task_class_not_qualified':
      case 'defer_quality_tier_insufficient':
      case 'defer_quality_tier_not_qualified':
        return { decision: 'blocked', reasonCode: ORC.MODEL_QUALIFICATION_UNKNOWN, detail: detail ?? upstream, upstreamReasonCode: upstream };
      case 'defer_invalid_request':
      case 'reject_invalid_job':
      case 'defer_dependency_unmet':
      case 'defer_dependency_cycle':
        return { decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: detail ?? upstream, upstreamReasonCode: upstream };
      case 'defer_slots_allowed_zero':
      case 'defer_no_valid_slot':
        if (slotIds.length === 0) return { decision: 'blocked', reasonCode: ORC.CAPACITY_ZERO, detail: 'no_slots_configured', upstreamReasonCode: upstream };
        if ((report?.layers?.broker?.rejectedSlots?.length ?? 0) > 0) return { decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR, detail: 'slot_descriptor_rejected', upstreamReasonCode: upstream };
        return { decision: 'blocked', reasonCode: ORC.CAPACITY_ZERO, detail: detail ?? upstream, upstreamReasonCode: upstream };
      default:
        return { decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR, detail: `unmapped_pool_reason:${String(code)}${detail ? `:${detail}` : ''}`, upstreamReasonCode: upstream };
    }
  }

  function classifyPoolResult(report, decision) {
    if (report && report.blocked === true && isRecord(report.blocker)) {
      return classifyReason(report.blocker.reasonCode, report.blocker.detail ?? null, true, report);
    }
    if (!isRecord(decision)) {
      if (report && isRecord(report.blocker)) return classifyReason(report.blocker.reasonCode, report.blocker.detail ?? null, true, report);
      return { decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'no_pool_decision', upstreamReasonCode: null };
    }
    let code = decision.reasonCode;
    let detail = decision.detail ?? null;
    if ((code === 'defer_blocked_by_planner' || code === 'defer_slots_allowed_zero') && typeof decision.policyReasonCode === 'string') {
      code = decision.policyReasonCode;
      detail = decision.policyDetail ?? detail;
    }
    if (code === 'defer_blocked_by_planner' && report && isRecord(report.blocker)) {
      code = report.blocker.reasonCode;
      detail = report.blocker.detail ?? detail;
    }
    return classifyReason(code, detail, false, report);
  }

  // --- Input validation helpers.
  function validateAcquireInput(input) {
    if (!isRecord(input)) return { error: 'request_not_object' };
    const runIdRaw = input.runId ?? input.requestId ?? input.id;
    if (!isNonEmptyString(runIdRaw) || runIdRaw.length > 200) return { error: 'runId_required' };
    const runId = runIdRaw.trim();
    if (typeof input.taskClass !== 'string' || !TASK_CLASS_SET.has(input.taskClass)) return { error: 'task_class_invalid' };
    const priority = input.priority === undefined ? 100 : input.priority;
    if (!Number.isInteger(priority) || Math.abs(priority) > 1000000) return { error: 'priority_invalid' };
    let requiredTier = null;
    if (input.requiredTier !== undefined && input.requiredTier !== null) {
      if (typeof input.requiredTier !== 'string' || !TIERS.includes(input.requiredTier)) return { error: 'required_tier_invalid' };
      requiredTier = input.requiredTier;
    }
    const reqMaxAttempts = input.maxAttempts === undefined ? maxAttempts : input.maxAttempts;
    if (!Number.isInteger(reqMaxAttempts) || reqMaxAttempts < 1 || reqMaxAttempts > 64) return { error: 'max_attempts_invalid' };
    if (input.owner !== undefined && input.owner !== null && !isNonEmptyString(input.owner)) return { error: 'owner_invalid' };
    const owner = isNonEmptyString(input.owner) ? input.owner.trim() : defaultOwner;
    if (input.modelId !== undefined && input.modelId !== null && !isNonEmptyString(input.modelId)) return { error: 'model_id_invalid' };
    return { runId, taskClass: input.taskClass, priority, requiredTier, maxAttempts: reqMaxAttempts, owner };
  }

  function readCredentials(input) {
    const source = isRecord(input.lease) ? input.lease : input;
    const leaseId = isNonEmptyString(source.leaseId) ? source.leaseId : null;
    const fencingToken = Number.isInteger(source.fencingToken) && source.fencingToken >= 1 ? source.fencingToken : null;
    const attempt = Number.isInteger(source.attempt) && source.attempt >= 1 ? source.attempt : null;
    return { leaseId, fencingToken, attempt };
  }

  function credentialsComplete(creds) {
    return creds.leaseId !== null && creds.fencingToken !== null && creds.attempt !== null;
  }

  function validateLiveCredentials(entry, creds, now, { allowExpired = false } = {}) {
    const live = entry.lease;
    if (!live) {
      const watermark = Number(poolStates.get(entry.poolKey)?.broker?.fencingTokenByJob?.[entry.runId] ?? 0) || 0;
      if (creds.fencingToken !== null && watermark > creds.fencingToken) {
        return { ok: false, reasonCode: ORC.STALE_FENCING_TOKEN, detail: 'fencing_token_below_watermark' };
      }
      return { ok: false, reasonCode: ORC.LEASE_UNKNOWN, detail: 'no_live_lease' };
    }
    if (creds.fencingToken !== live.fencingToken) {
      return { ok: false, reasonCode: ORC.STALE_FENCING_TOKEN, detail: 'fencing_token_mismatch' };
    }
    if (creds.attempt !== live.attempt) {
      return { ok: false, reasonCode: ORC.ATTEMPT_MISMATCH, detail: 'attempt_mismatch' };
    }
    if (creds.leaseId !== live.leaseId) {
      return { ok: false, reasonCode: ORC.STALE_FENCING_TOKEN, detail: 'lease_id_mismatch' };
    }
    if (!allowExpired && now >= live.expiresAt) {
      return { ok: false, reasonCode: ORC.LEASE_EXPIRED, detail: 'lease_expired' };
    }
    return { ok: true, lease: live };
  }

  function mapRenewRejection(rejected) {
    const code = rejected?.reasonCode ?? null;
    const detail = rejected?.detail ?? null;
    switch (code) {
      case 'renewal_rejected_lease_expired':
        return { decision: 'blocked', reasonCode: ORC.LEASE_EXPIRED, detail: detail ?? 'lease_expired', upstreamReasonCode: code };
      case 'renewal_rejected_stale_fencing_token':
        return { decision: 'blocked', reasonCode: ORC.STALE_FENCING_TOKEN, detail: detail ?? 'stale_fencing_token', upstreamReasonCode: code };
      case 'renewal_rejected_attempt_mismatch':
        return { decision: 'blocked', reasonCode: ORC.ATTEMPT_MISMATCH, detail: detail ?? 'attempt_mismatch', upstreamReasonCode: code };
      case 'renewal_rejected_unknown_lease':
      case 'renewal_rejected_lease_inactive':
        return { decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: detail ?? 'lease_unknown', upstreamReasonCode: code };
      default:
        return { decision: 'blocked', reasonCode: ORC.RENEWAL_REJECTED, detail: detail ?? code ?? 'renewal_rejected', upstreamReasonCode: code };
    }
  }

  // -------------------------------------------------------------------------
  // Public methods
  // -------------------------------------------------------------------------

  function acquire(input = {}) {
    const now = safeNow();
    if (now === null) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR, detail: 'clock_error', requestId: isRecord(input) ? (input.runId ?? input.requestId ?? null) : null });
    }
    const requestIdForError = isRecord(input) ? (typeof (input.runId ?? input.requestId ?? input.id) === 'string' ? (input.runId ?? input.requestId ?? input.id) : null) : null;
    const validation = validateAcquireInput(input);
    if (validation.error) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: validation.error, requestId: requestIdForError, at: now });
    }
    const { runId, taskClass, priority, owner } = validation;
    let entry = entries.get(runId) ?? null;
    if (entry !== null && TERMINAL_STATUSES.has(entry.status)) {
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.REQUEST_TERMINAL, detail: `request_${entry.status}`,
        requestId: runId, at: now, terminal: true,
      });
    }

    let model;
    try {
      model = resolveModel(input);
    } catch {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'model_resolver_error', requestId: runId, at: now });
    }
    if (model === null) {
      const mismatch = isNonEmptyString(input.modelId) && defaultModel !== null && input.modelId !== defaultModel.id;
      return makeDecision({
        decision: 'blocked', reasonCode: mismatch ? ORC.REQUEST_INVALID : ORC.MODEL_MEMORY_UNKNOWN,
        detail: mismatch ? 'model_mismatch' : 'model_not_configured', requestId: runId, at: now, terminal: true,
      });
    }

    // Quality gate (G2 boundary): evaluated at the injected clock.
    const qualification = loadQualification(model, now);
    const check = checkTaskClassQualified(qualification, taskClass);
    if (!check.qualified) {
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.MODEL_QUALIFICATION_UNKNOWN, detail: check.detail,
        source: 'localModelQualityLedger', requestId: runId, at: now, terminal: true,
        quality: qualitySummary(qualification, check), gate: null,
        extra: { modelId: model.id, taskClass },
      });
    }
    // Caller-requested minimum tier must be covered by the trusted evidence.
    const requestedTier = validation.requiredTier ?? lowestTier(qualification.qualifiedQualityTiers);
    if (!TIERS.includes(requestedTier) || !qualification.qualifiedQualityTiers.includes(requestedTier)) {
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.MODEL_QUALIFICATION_UNKNOWN, detail: 'quality_tier_not_qualified',
        source: 'localModelQualityLedger', requestId: runId, at: now, terminal: true,
        quality: qualitySummary(qualification, { ...check, qualified: false, detail: 'quality_tier_not_qualified' }), gate: null,
        extra: { modelId: model.id, taskClass, requiredTier: requestedTier },
      });
    }

    if (entry !== null) {
      // Same request id → idempotent replay path only; a different request
      // reusing a live/queued id is rejected rather than silently remapped.
      if (entry.taskClass !== taskClass || entry.modelId !== model.id
          || (validation.requiredTier !== null && validation.requiredTier !== entry.requiredTier)
          || (input.priority !== undefined && input.priority !== entry.priority)
          || (input.maxAttempts !== undefined && input.maxAttempts !== entry.maxAttempts)) {
        return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'run_id_reused_with_different_request', requestId: runId, at: now, terminal: true });
      }
    }

    const deviceRead = readDevice(now);
    if (deviceRead.preReason !== null) {
      const decision = 'deferred';
      return makeDecision({
        decision, reasonCode: 'defer_unknown_telemetry', detail: deviceRead.preReason,
        upstreamReasonCode: 'defer_unknown_telemetry', retryAfterMs: retryHint(decision), terminal: false,
        requestId: runId, at: now, quality: qualitySummary(qualification, check),
        extra: { modelId: model.id, taskClass },
      });
    }
    const device = deviceRead.device;
    const deviceId = typeof device.id === 'string' && device.id !== '' ? device.id : null;
    if (deviceId === null) {
      return makeDecision({
        decision: 'deferred', reasonCode: 'defer_unknown_telemetry', detail: 'missing_telemetry:device.id',
        upstreamReasonCode: 'defer_unknown_telemetry', retryAfterMs: retryDeferredMs, terminal: false,
        requestId: runId, at: now, quality: qualitySummary(qualification, check),
        extra: { modelId: model.id, taskClass },
      });
    }
    const poolKey = `${deviceId}::${model.id}`;
    if (entry !== null && entry.poolKey !== poolKey) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'device_or_model_changed_for_request', requestId: runId, at: now, terminal: true });
    }
    const isNew = entry === null;
    if (isNew) {
      entry = {
        runId, poolKey, deviceId, modelId: model.id, owner, taskClass, priority,
        requiredTier: requestedTier, maxAttempts: validation.maxAttempts,
        submittedAt: now, idempotencyKey: `local-ai-run:${runId}`,
        attemptsConsumed: 0, status: 'waiting', lease: null, terminalReason: null, leaseDelivered: false,
      };
      entries.set(runId, entry);
      poolModels.set(poolKey, model);
    }
    const prevLease = entry.lease ? { ...entry.lease } : null;

    let report;
    try {
      report = tickPool({ now, poolKey, device, model, qualification, events: null });
    } catch (error) {
      if (isNew) entries.delete(runId);
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR,
        detail: `pool_tick_failed:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`,
        requestId: runId, at: now, quality: qualitySummary(qualification, check),
        extra: { modelId: model.id, taskClass },
      });
    }

    if (entry.status === 'deadletter') {
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.REQUEST_TERMINAL, detail: 'deadletter_max_attempts',
        requestId: runId, at: now, terminal: true, quality: qualitySummary(qualification, check),
        gate: gateSummary(report, qualification), extra: { modelId: model.id, taskClass },
      });
    }

    const liveLease = entry.lease;
    if (liveLease !== null) {
      const replay = !isNew && entry.leaseDelivered === true && prevLease !== null
        && prevLease.leaseId === liveLease.leaseId && prevLease.fencingToken === liveLease.fencingToken && prevLease.attempt === liveLease.attempt
        && prevLease.expiresAt === liveLease.expiresAt;
      const detail = replay ? 'lease_replayed' : (liveLease.attempt > 1 ? 'lease_reacquired' : 'lease_acquired');
      entry.leaseDelivered = true;
      return makeDecision({
        decision: 'allowed', reasonCode: ORC.ALLOWED, detail,
        upstreamReasonCode: 'start_on_worker_slot', source: 'localModelPoolController',
        requestId: runId, lease: freezeLease(liveLease, entry, leaseTtlMs), at: now, idempotentReplay: replay,
        quality: qualitySummary(qualification, check), gate: gateSummary(report, qualification),
        extra: { modelId: model.id, taskClass },
      });
    }

    const poolDecision = (report.decisions ?? []).find((item) => item.jobId === runId) ?? null;
    const mapped = classifyPoolResult(report, poolDecision);
    if (mapped.decision === 'blocked') {
      // Non-retryable: drop a fresh/blocked entry so it never holds queue position.
      entries.delete(runId);
      return makeDecision({
        decision: 'blocked', reasonCode: mapped.reasonCode, detail: mapped.detail,
        upstreamReasonCode: mapped.upstreamReasonCode, source: 'localModelPoolController',
        requestId: runId, at: now, terminal: true, quality: qualitySummary(qualification, check),
        gate: gateSummary(report, qualification), extra: { modelId: model.id, taskClass },
      });
    }
    return makeDecision({
      decision: mapped.decision, reasonCode: mapped.reasonCode, detail: mapped.detail,
      upstreamReasonCode: mapped.upstreamReasonCode, source: 'localModelPoolController',
      retryAfterMs: retryHint(mapped.decision), terminal: false,
      requestId: runId, at: now, quality: qualitySummary(qualification, check),
      gate: gateSummary(report, qualification), extra: { modelId: model.id, taskClass },
    });
  }

  function renew(input = {}) {
    const now = safeNow();
    if (now === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR, detail: 'clock_error' });
    if (!isRecord(input)) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'request_not_object', at: now });
    const runId = input.runId ?? input.requestId;
    if (!isNonEmptyString(runId)) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'runId_required', at: now });
    const entry = entries.get(runId) ?? null;
    if (entry === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: 'request_not_found', requestId: runId, at: now });
    if (TERMINAL_STATUSES.has(entry.status)) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_TERMINAL, detail: `request_${entry.status}`, requestId: runId, at: now, terminal: true });
    }
    const creds = readCredentials(input);
    if (!credentialsComplete(creds)) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_CREDENTIALS_INVALID, detail: 'lease_credentials_required', requestId: runId, at: now });
    }
    const ttlMs = input.ttlMs === undefined ? leaseTtlMs : input.ttlMs;
    if (!isFiniteNumber(ttlMs) || ttlMs <= 0) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.RENEWAL_REJECTED, detail: 'ttlMs_invalid', requestId: runId, at: now });
    }
    const model = poolModels.get(entry.poolKey) ?? null;
    if (model === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: 'model_context_missing', requestId: runId, at: now });
    const deviceRead = readDevice(now);
    const device = deviceRead.preReason === null ? deviceRead.device : undefined;
    const qualification = loadQualification(model, now);

    let report;
    try {
      report = tickPool({
        now, poolKey: entry.poolKey, device, model, qualification,
        events: { heartbeats: [{ leaseId: creds.leaseId, jobId: runId, fencingToken: creds.fencingToken, attempt: creds.attempt, ttlMs }] },
      });
    } catch (error) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.RENEWAL_REJECTED, detail: `pool_tick_failed:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`, requestId: runId, at: now });
    }

    const renewal = (report.plan?.renewals ?? []).find((item) => item.leaseId === creds.leaseId && item.jobId === runId) ?? null;
    if (renewal !== null && entry.lease !== null) {
      entry.leaseDelivered = true;
      return makeDecision({
        decision: 'allowed', reasonCode: ORC.RENEWED, detail: 'lease_renewed',
        upstreamReasonCode: 'lease_renewed', source: 'localModelWorkerBroker',
        requestId: runId, lease: freezeLease(entry.lease, entry, ttlMs), at: now,
        quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
        extra: { modelId: entry.modelId, taskClass: entry.taskClass, previousExpiresAt: renewal.previousExpiresAt ?? null },
      });
    }

    const rejected = (report.plan?.rejectedRenewals ?? []).find((item) => item.leaseId === creds.leaseId && (item.jobId === undefined || item.jobId === runId))
      ?? (report.plan?.rejectedRenewals ?? []).find((item) => item.leaseId === creds.leaseId)
      ?? null;
    const poolDecision = (report.decisions ?? []).find((item) => item.jobId === runId) ?? null;
    // A missing live lease after this tick means the holder's lease was
    // invalidated (device gate closed, quality lost, cooperative preemption).
    const gateInvalidation = (() => {
      if (entry.lease !== null) return null;
      if (report.blocked === true && isRecord(report.blocker)) {
        return classifyReason(report.blocker.reasonCode, report.blocker.detail ?? null, true, report);
      }
      if (entry.invalidatedBy) {
        return classifyReason(entry.invalidatedBy.reasonCode, entry.invalidatedBy.detail ?? null, false, report);
      }
      return null;
    })();
    if (rejected !== null) {
      // The broker refused the heartbeat because admission closed / capacity
      // dropped in this same tick. Report the gate reason (thermal, CI, Kiorly,
      // quality, capacity …) rather than only the broker's coarse code, and
      // mark the lease invalidated so the holder stops using it.
      if (gateInvalidation !== null && gateInvalidation.decision !== 'allowed') {
        const gate = gateInvalidation;
        return makeDecision({
          decision: gate.decision, reasonCode: gate.reasonCode, detail: gate.detail,
          upstreamReasonCode: rejected.reasonCode, source: 'localModelPoolController',
          retryAfterMs: retryHint(gate.decision), terminal: gate.decision === 'blocked',
          requestId: runId, at: now, leaseInvalidated: true,
          quality: qualitySummary(qualification, checkTaskClassQualified(qualification, entry.taskClass)),
          gate: gateSummary(report, qualification),
          extra: { modelId: entry.modelId, taskClass: entry.taskClass, leaseInvalidated: true },
        });
      }
      const mapped = mapRenewRejection(rejected);
      return makeDecision({
        decision: mapped.decision, reasonCode: mapped.reasonCode, detail: mapped.detail,
        upstreamReasonCode: mapped.upstreamReasonCode, source: 'localModelWorkerBroker',
        requestId: runId, at: now, terminal: mapped.decision === 'blocked',
        quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
        extra: { modelId: entry.modelId, taskClass: entry.taskClass },
      });
    }

    const suppressed = (report.plan?.suppressedRenewals ?? []).find((item) => item.leaseId === creds.leaseId && item.jobId === runId) ?? null;
    if (gateInvalidation !== null && gateInvalidation.decision !== 'allowed') {
      const gate = gateInvalidation;
      return makeDecision({
        decision: gate.decision, reasonCode: gate.reasonCode, detail: gate.detail,
        upstreamReasonCode: suppressed?.reasonCode ?? gate.upstreamReasonCode ?? 'lease_invalidated', source: 'localModelPoolController',
        retryAfterMs: retryHint(gate.decision), terminal: gate.decision === 'blocked',
        requestId: runId, at: now, leaseInvalidated: true,
        quality: qualitySummary(qualification, checkTaskClassQualified(qualification, entry.taskClass)),
        gate: gateSummary(report, qualification),
        extra: { modelId: entry.modelId, taskClass: entry.taskClass, leaseInvalidated: true },
      });
    }
    if (suppressed !== null || poolDecision !== null) {
      const gate = classifyPoolResult(report, poolDecision ?? { reasonCode: suppressed.reasonCode, detail: suppressed.detail ?? null });
      return makeDecision({
        decision: gate.decision, reasonCode: gate.reasonCode, detail: gate.detail,
        upstreamReasonCode: gate.upstreamReasonCode, source: 'localModelPoolController',
        retryAfterMs: retryHint(gate.decision), terminal: gate.decision === 'blocked',
        requestId: runId, at: now, leaseInvalidated: true,
        quality: qualitySummary(qualification, checkTaskClassQualified(qualification, entry.taskClass)),
        gate: gateSummary(report, qualification),
        extra: { modelId: entry.modelId, taskClass: entry.taskClass, leaseInvalidated: true },
      });
    }
    return makeDecision({
      decision: 'blocked', reasonCode: ORC.RENEWAL_REJECTED, detail: 'not_renewed',
      requestId: runId, at: now, quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
    });
  }

  function completeOutcome(input, outcomeOverride = null) {
    const now = safeNow();
    if (now === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR, detail: 'clock_error' });
    if (!isRecord(input)) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'request_not_object', at: now });
    const runId = input.runId ?? input.requestId;
    if (!isNonEmptyString(runId)) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'runId_required', at: now });
    const outcome = normalizeOutcome(outcomeOverride ?? input.outcome);
    if (outcome === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'outcome_invalid', requestId: runId, at: now });
    const entry = entries.get(runId) ?? null;
    if (entry === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: 'request_not_found', requestId: runId, at: now });
    if (TERMINAL_STATUSES.has(entry.status)) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_TERMINAL, detail: `request_${entry.status}`, requestId: runId, at: now, terminal: true });
    }
    const creds = readCredentials(input);
    if (!credentialsComplete(creds)) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_CREDENTIALS_INVALID, detail: 'lease_credentials_required', requestId: runId, at: now });
    }
    const check = validateLiveCredentials(entry, creds, now, { allowExpired: false });
    if (!check.ok) {
      return makeDecision({
        decision: 'blocked', reasonCode: check.reasonCode, detail: check.detail,
        source: 'localModelWorkerBroker', requestId: runId, at: now, terminal: false,
        extra: { modelId: entry.modelId, taskClass: entry.taskClass, heldLeaseUnaffected: true },
      });
    }
    const model = poolModels.get(entry.poolKey) ?? null;
    if (model === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: 'model_context_missing', requestId: runId, at: now });
    const deviceRead = readDevice(now);
    const device = deviceRead.preReason === null ? deviceRead.device : undefined;
    const qualification = loadQualification(model, now);
    const events = outcome === 'succeeded'
      ? { completions: [{ jobId: runId, leaseId: creds.leaseId, fencingToken: creds.fencingToken, attempt: creds.attempt, outcome: 'succeeded' }] }
      : { cancellations: [{ jobId: runId }] };

    let report;
    try {
      report = tickPool({ now, poolKey: entry.poolKey, device, model, qualification, events });
    } catch (error) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.COMPLETION_REJECTED, detail: `pool_tick_failed:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`, requestId: runId, at: now });
    }
    const releasedLease = freezeLease(check.lease, entry, leaseTtlMs);

    if (outcome === 'succeeded') {
      const accepted = (report.plan?.completions?.accepted ?? []).find((item) => (
        item.jobId === runId && item.leaseId === creds.leaseId && item.fencingToken === creds.fencingToken && item.attempt === creds.attempt
      ));
      if (accepted) {
        entry.status = 'completed';
        entry.lease = null;
        return makeDecision({
          decision: 'allowed', reasonCode: ORC.COMPLETED, detail: 'lease_completed',
          upstreamReasonCode: 'completion_accepted', source: 'localModelWorkerBroker',
          requestId: runId, released: true, releasedLease, at: now,
          quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
          extra: { modelId: entry.modelId, taskClass: entry.taskClass, terminal: true },
        });
      }
      const rejected = (report.plan?.completions?.rejected ?? []).find((item) => item.jobId === runId) ?? null;
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.COMPLETION_REJECTED,
        detail: rejected ? (rejected.detail ?? rejected.reasonCode ?? 'completion_rejected') : 'completion_not_accepted',
        upstreamReasonCode: rejected?.reasonCode ?? null, source: 'localModelWorkerBroker',
        requestId: runId, at: now, terminal: false,
        quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
      });
    }

    const cancelResult = (report.plan?.cancellations ?? []).find((item) => item.jobId === runId) ?? null;
    if (cancelResult && (cancelResult.outcome === 'cancelled' || cancelResult.outcome === 'already_cancelled')) {
      entry.status = outcome === 'cancelled' ? 'cancelled' : 'failed';
      entry.lease = null;
      return makeDecision({
        decision: 'allowed',
        reasonCode: outcome === 'cancelled' ? ORC.CANCELLED : ORC.RELEASED,
        detail: outcome === 'cancelled' ? 'lease_cancelled' : 'lease_released_on_failure',
        upstreamReasonCode: cancelResult.reasonCode ?? null, source: 'localModelWorkerBroker',
        requestId: runId, released: true, releasedLease, at: now,
        quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
        extra: { modelId: entry.modelId, taskClass: entry.taskClass, terminal: true },
      });
    }
    return makeDecision({
      decision: 'blocked', reasonCode: outcome === 'cancelled' ? ORC.CANCEL_REJECTED : ORC.COMPLETION_REJECTED,
      detail: cancelResult ? `cancel_result:${cancelResult.outcome}` : 'release_not_confirmed',
      upstreamReasonCode: cancelResult?.reasonCode ?? null, source: 'localModelWorkerBroker',
      requestId: runId, at: now, quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
    });
  }

  function complete(input = {}) {
    return completeOutcome(input, null);
  }

  function cancel(input = {}) {
    const now = safeNow();
    if (now === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.ADMISSION_ERROR, detail: 'clock_error' });
    if (!isRecord(input)) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'request_not_object', at: now });
    const runId = input.runId ?? input.requestId;
    if (!isNonEmptyString(runId)) return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_INVALID, detail: 'runId_required', at: now });
    const entry = entries.get(runId) ?? null;
    if (entry === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: 'request_not_found', requestId: runId, at: now });
    if (entry.status === 'cancelled') {
      return makeDecision({ decision: 'allowed', reasonCode: ORC.CANCELLED, detail: 'already_cancelled', requestId: runId, at: now, idempotentReplay: true, released: false });
    }
    if (TERMINAL_STATUSES.has(entry.status)) {
      // A failed/deadlettered error release already took the slot; cancelling a
      // completed prompt is rejected visibly.
      if (entry.status === 'failed' || entry.status === 'deadletter') {
        return makeDecision({ decision: 'allowed', reasonCode: ORC.CANCELLED, detail: `already_released:${entry.status}`, requestId: runId, at: now, idempotentReplay: true, released: false });
      }
      return makeDecision({ decision: 'blocked', reasonCode: ORC.REQUEST_TERMINAL, detail: `request_${entry.status}`, requestId: runId, at: now, terminal: true });
    }
    if (input.onlyIfUnleased === true && entry.lease !== null) {
      // Used by the gate when a newer scheduler attempt supersedes an older
      // pending request id: a request that currently holds a lease is never
      // cancelled by supersession.
      return makeDecision({
        decision: 'blocked', reasonCode: ORC.CANCEL_REJECTED, detail: 'lease_active_not_cancelled',
        requestId: runId, at: now, terminal: false,
        extra: { heldLeaseUnaffected: true },
      });
    }
    const hasCredentials = input.lease !== undefined || input.leaseId !== undefined || input.fencingToken !== undefined || input.attempt !== undefined;
    if (hasCredentials) {
      const creds = readCredentials(input);
      if (!credentialsComplete(creds)) {
        return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_CREDENTIALS_INVALID, detail: 'lease_credentials_required', requestId: runId, at: now });
      }
      // Cancellation needs the live holder's token: a stale attempt must never
      // cancel a newer lease for the same request id.
      const check = validateLiveCredentials(entry, creds, now, { allowExpired: true });
      if (!check.ok) {
        return makeDecision({
          decision: 'blocked', reasonCode: check.reasonCode, detail: check.detail,
          requestId: runId, at: now, terminal: false,
          extra: { modelId: entry.modelId, taskClass: entry.taskClass, heldLeaseUnaffected: true },
        });
      }
    }
    const model = poolModels.get(entry.poolKey) ?? null;
    if (model === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.LEASE_UNKNOWN, detail: 'model_context_missing', requestId: runId, at: now });
    const deviceRead = readDevice(now);
    const device = deviceRead.preReason === null ? deviceRead.device : undefined;
    const qualification = loadQualification(model, now);
    let report;
    try {
      report = tickPool({
        now, poolKey: entry.poolKey, device, model, qualification,
        events: { cancellations: [{ jobId: runId }] },
      });
    } catch (error) {
      return makeDecision({ decision: 'blocked', reasonCode: ORC.CANCEL_REJECTED, detail: `pool_tick_failed:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`, requestId: runId, at: now });
    }
    const result = (report.plan?.cancellations ?? []).find((item) => item.jobId === runId) ?? null;
    if (result && (result.outcome === 'cancelled' || result.outcome === 'already_cancelled')) {
      const held = entry.lease ? freezeLease(entry.lease, entry, leaseTtlMs) : null;
      entry.status = 'cancelled';
      entry.lease = null;
      return makeDecision({
        decision: 'allowed', reasonCode: ORC.CANCELLED,
        detail: result.outcome === 'already_cancelled' ? 'already_cancelled' : 'lease_cancelled',
        upstreamReasonCode: result.reasonCode ?? null, source: 'localModelWorkerBroker',
        requestId: runId, released: true, releasedLease: held, at: now,
        quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
        extra: { modelId: entry.modelId, taskClass: entry.taskClass, terminal: true },
      });
    }
    return makeDecision({
      decision: 'blocked', reasonCode: ORC.CANCEL_REJECTED,
      detail: result ? `cancel_result:${result.outcome}` : 'cancel_not_confirmed',
      upstreamReasonCode: result?.reasonCode ?? null, source: 'localModelWorkerBroker',
      requestId: runId, at: now, quality: qualitySummary(qualification, null), gate: gateSummary(report, qualification),
    });
  }

  function release(input = {}) {
    const outcome = normalizeOutcome(input?.outcome ?? 'failed');
    if (outcome === null) return makeDecision({ decision: 'blocked', reasonCode: ORC.RELEASE_REJECTED, detail: 'outcome_invalid', requestId: isRecord(input) ? (input.runId ?? input.requestId ?? null) : null });
    if (outcome === 'cancelled') return cancel(input);
    return completeOutcome({ ...input, outcome: input?.outcome ?? 'failed' }, outcome);
  }

  /** Read-only, token-free snapshot for diagnostics/tests. */
  function snapshot() {
    const now = safeNow();
    const counts = { waiting: 0, active: 0, completed: 0, cancelled: 0, failed: 0, deadletter: 0 };
    for (const entry of entries.values()) counts[entry.status] = (counts[entry.status] ?? 0) + 1;
    const pools = [];
    for (const [poolKey, state] of poolStates.entries()) {
      const leases = (state.leases ?? []).map((lease) => Object.freeze({
        runId: lease.jobId, slotId: lease.slotId, attempt: lease.attempt, expiresAt: lease.expiresAt,
      }));
      pools.push(Object.freeze({
        poolKey,
        deviceId: state.deviceId ?? null,
        modelId: state.modelId ?? null,
        activeLeases: Object.freeze(leases),
        fencingWatermarks: Object.freeze({ ...(state.broker?.fencingTokenByJob ?? {}) }),
      }));
    }
    return Object.freeze({
      version: LOCAL_AI_RUNTIME_ADMISSION_VERSION,
      at: now,
      leaseTtlMs,
      maxLeaseTtlMs,
      slotIds: Object.freeze([...slotIds]),
      pools: Object.freeze(pools),
      counts: Object.freeze(counts),
    });
  }

  return Object.freeze({
    version: LOCAL_AI_RUNTIME_ADMISSION_VERSION,
    leaseTtlMs,
    maxLeaseTtlMs,
    slotIds: Object.freeze([...slotIds]),
    policy: poolPolicy,
    acquire,
    renew,
    release,
    complete,
    cancel,
    snapshot,
  });
}

// ---------------------------------------------------------------------------
// goalPromptWorker integration seam
// ---------------------------------------------------------------------------

export function resolveLocalAIRuntimeAdmissionMode(value) {
  const raw = value === undefined || value === null
    ? (process.env[LOCAL_AI_RUNTIME_ADMISSION_MODE_ENV] ?? 'governed')
    : value;
  const mode = String(raw).trim().toLowerCase();
  if (!LOCAL_AI_RUNTIME_ADMISSION_MODES.includes(mode)) {
    throw runtimeError(
      'local_ai_admission/invalid_mode',
      `local AI admission mode must be one of ${LOCAL_AI_RUNTIME_ADMISSION_MODES.join(', ')}`,
    );
  }
  return mode;
}

/** Bounded exponential retry delay derived from the scheduler attempt count. */
export function localAIRuntimeAdmissionRetryDelayMs(attempts, { baseDelayMs, maxDelayMs } = {}) {
  const base = Number.isInteger(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : LOCAL_AI_RUNTIME_ADMISSION_GATE_RETRY_DEFAULTS.baseDelayMs;
  const max = Number.isInteger(maxDelayMs) && maxDelayMs >= base ? maxDelayMs : Math.max(base, LOCAL_AI_RUNTIME_ADMISSION_GATE_RETRY_DEFAULTS.maxDelayMs);
  const n = Number(attempts);
  const exponent = Number.isFinite(n) ? Math.min(30, Math.max(0, Math.floor(n) - 1)) : 0;
  const delay = Math.floor(base * (2 ** exponent));
  return Math.max(base, Math.min(max, delay));
}

/**
 * Build the gate object injected into createGoalPromptWorker as
 * `env.localAIAdmission`.
 *
 * `classifyRun(run)` is a server-owned classifier. It returns null for any run
 * that is not going to execute a local model, or a request object
 *   { taskClass, modelId?, priority?, requiredTier?, owner?, runId? }
 * for a local-model run. The default request id is attempt-scoped
 * (`local-ai-prompt:<runId>:attempt-<attempts>`) because a completed/cancelled
 * request id is terminal — the scheduler's next attempt must be a new request.
 *
 * mode 'off' (or null classification) makes the gate inert. Mode 'governed'
 * requires a classifier; when the gate is injected, unclassifiable-but-
 * attempted local prompts must fail closed rather than silently bypass.
 */
export function createLocalAIRuntimeAdmissionGate({
  admission, mode = undefined, classifyRun = null, retry = null, deferRetry = null,
} = {}) {
  if (!admission || typeof admission.acquire !== 'function' || typeof admission.release !== 'function'
      || typeof admission.renew !== 'function') {
    throw runtimeError('local_ai_admission/invalid_admission', 'a local AI runtime admission coordinator with acquire()/renew()/release() is required');
  }
  const resolvedMode = resolveLocalAIRuntimeAdmissionMode(mode);
  if (classifyRun !== null && typeof classifyRun !== 'function') {
    throw runtimeError('local_ai_admission/invalid_classifier', 'classifyRun must be a function or null');
  }
  if (resolvedMode === 'governed' && typeof classifyRun !== 'function') {
    throw runtimeError('local_ai_admission/invalid_classifier', 'governed local AI admission requires a server-owned classifyRun(run) function');
  }
  if (deferRetry !== null && typeof deferRetry !== 'function') {
    throw runtimeError('local_ai_admission/invalid_defer_retry', 'deferRetry must be a function or null');
  }
  const baseDelayMs = retry?.baseDelayMs ?? LOCAL_AI_RUNTIME_ADMISSION_GATE_RETRY_DEFAULTS.baseDelayMs;
  const maxDelayMs = retry?.maxDelayMs ?? LOCAL_AI_RUNTIME_ADMISSION_GATE_RETRY_DEFAULTS.maxDelayMs;
  if (!Number.isInteger(baseDelayMs) || baseDelayMs < 1 || !Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw runtimeError('local_ai_admission/invalid_retry', 'retry delays must be positive integers with maxDelayMs >= baseDelayMs');
  }
  // Process-local: last request id classified per prompt run, so a later
  // scheduler attempt (attempts incremented → new request id) supersedes the
  // older attempt's still-pending (unleased) request instead of leaving a
  // ghost waiter that could later be auto-started and hold a slot unused.
  const lastRequestByPrompt = new Map();
  return Object.freeze({
    mode: resolvedMode,
    admission,
    ttlMs: Number.isFinite(admission.leaseTtlMs) ? admission.leaseTtlMs : null,
    retry: Object.freeze({ baseDelayMs, maxDelayMs }),
    retryDelayMs(attempts) { return localAIRuntimeAdmissionRetryDelayMs(attempts, { baseDelayMs, maxDelayMs }); },
    deferRetry(run, delayMs) {
      if (typeof deferRetry !== 'function') return false;
      return deferRetry(run, delayMs);
    },
    requestForRun(run) {
      if (resolvedMode !== 'governed') return null;
      const classified = classifyRun(run);
      if (classified === null || classified === undefined) return null;
      if (!isRecord(classified)) {
        throw runtimeError('local_ai_admission/invalid_classification', 'classifyRun(run) must return null or a request object');
      }
      const attempts = Number(run?.attempts ?? 0) || 0;
      const baseRunId = isNonEmptyString(classified.runId) ? classified.runId.trim() : `local-ai-prompt:${isNonEmptyString(run?.id) ? run.id : 'run'}:attempt-${attempts}`;
      const promptKey = isNonEmptyString(run?.id) ? run.id : null;
      if (promptKey !== null) {
        const previous = lastRequestByPrompt.get(promptKey) ?? null;
        if (previous !== null && previous !== baseRunId && typeof admission.cancel === 'function') {
          try {
            admission.cancel({ runId: previous, onlyIfUnleased: true, reason: 'superseded-by-next-attempt' });
          } catch { /* supersession is best effort; the old request keeps its own TTL/queue state */ }
        }
        lastRequestByPrompt.set(promptKey, baseRunId);
      }
      return { ...classified, runId: baseRunId };
    },
  });
}

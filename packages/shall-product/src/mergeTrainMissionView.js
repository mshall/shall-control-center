// W823 — read-only Mission Control projection for the Local Merge Train.
//
// Pure deterministic module. No filesystem, network, timers, randomness or
// database access. Time is taken ONLY from the caller's explicit `options.now`;
// this module never calls Date.now(). The input is the owner-only
// `GET /api/v1/v7/local-ci/merge-train/status` payload (plus optional owner
// summaries for data the status payload does not expose yet; see the W823 doc).
//
// Output is an explicit-whitelist, bounded, deep-frozen UI model. Raw status
// fields are never spread: diffs, command output, criteria text, policy and
// seal options, writer tokens and any unknown property are simply not read.
// Values that look like secrets are replaced with the fixed `unavailable`
// sentinel and counted in `diagnostics`. Unknown statuses collapse to
// `unknown`; malformed or oversized input fails closed with fixed codes.

export const MERGE_TRAIN_MISSION_VIEW_SCHEMA = 'shall.missionControl.mergeTrainView.v1';
export const MERGE_TRAIN_MISSION_VIEW_VERSION = 1;
export const MERGE_TRAIN_STATUS_SCHEMA = 'shall.v7Lifecycle.mergeTrain.status.v1';
export const MERGE_TRAIN_PENDING_SEAL_SCHEMA = 'shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1';
export const MERGE_TRAIN_MISSION_VIEW_UNAVAILABLE = 'unavailable';

export const MERGE_TRAIN_MISSION_VIEW_LIMITS = Object.freeze({
  maxInputBytes: 512 * 1024,
  maxQueues: 20,
  maxCandidates: 50,
  maxCandidateIds: 50,
  maxSeals: 50,
  maxDeliveryPending: 25,
  maxCandidateOutcomes: 25,
  maxFindingCodes: 8,
  maxDiagnostics: 24,
  maxRunSummaries: 50,
  maxTextLength: 160,
  maxDurationMs: 24 * 60 * 60 * 1000,
});

// Static, content-free catalogue of owner routes the UI may link to. The
// projection publishes no action verbs of its own (`actionsAvailable:false`):
// callers must still use the authenticated owner session and the server-side
// request contracts (see docs/implementation/workstreams/merge-train-mission-view.md).
export const MERGE_TRAIN_OWNER_ROUTES = Object.freeze([
  Object.freeze({
    id: 'merge_train_status',
    method: 'GET',
    path: '/api/v1/v7/local-ci/merge-train/status',
    purpose: 'read_merge_train_status',
  }),
  Object.freeze({
    id: 'merge_train_review',
    method: 'POST',
    path: '/api/v1/v7/local-ci/merge-train/review',
    purpose: 'record_owner_explicit_composed_review',
  }),
  Object.freeze({
    id: 'merge_train_delivery_evidence',
    method: 'POST',
    path: '/api/v1/v7/local-ci/merge-train/delivery-evidence',
    purpose: 'record_owner_delivery_evidence_mapping',
  }),
  Object.freeze({
    id: 'merge_train_run',
    method: 'POST',
    path: '/api/v1/v7/local-ci/merge-train/run',
    purpose: 'run_merge_train',
  }),
  Object.freeze({
    id: 'local_ci_policy_read',
    method: 'GET',
    path: '/api/v1/v7/local-ci/policy',
    purpose: 'read_owner_local_ci_policy',
  }),
  Object.freeze({
    id: 'local_ci_policy_write',
    method: 'PUT',
    path: '/api/v1/v7/local-ci/policy',
    purpose: 'set_owner_local_ci_policy',
  }),
]);

const UNAVAILABLE = MERGE_TRAIN_MISSION_VIEW_UNAVAILABLE;
const CANDIDATE_STATUSES = Object.freeze(['queued', 'integrating', 'integrated', 'conflict', 'rejected']);
const TRAIN_STATUSES = Object.freeze(['completed', 'blocked', 'round_limit_exceeded', 'failed', 'cancelled']);
const CANDIDATE_DISPOSITIONS = Object.freeze([
  'merged', 'isolated', 'deferred', 'skipped', 'invalid', 'incomplete', 'blocked', 'stale_target_pending',
]);
const FAILING_VERDICTS = new Set(['fail', 'blocked', 'rejected', 'defect']);
const SEVERITY_RANK = Object.freeze({ critical: 0, warning: 1, info: 2 });

const SAFE_ID_RE = /^[A-Za-z0-9/._@:#-][A-Za-z0-9/._@:#-]*$/;
const SAFE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const SAFE_TEXT_RE = /^[A-Za-z0-9._@/#:\\ -]+$/;
const SHA_RE = /^[0-9a-fA-F]{40,64}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SECRET_VALUE_RE = [
  /^Bearer\s+/i,
  /(?:^|[^a-z])(?:token|secret|password|passwd|passphrase|api[_-]?key|credential|idempotency)[=:]/i,
  /^(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}/,
  /^sk-[A-Za-z0-9_-]{8,}/,
  /^xox[baprs]-[A-Za-z0-9-]{8,}/,
  /^AKIA[A-Z0-9]{12,}/,
  /^ey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
];

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function uniqueSorted(values) {
  return [...new Set(values)].sort(compareStrings);
}

function looksSecretLike(value) {
  if (typeof value !== 'string') return false;
  return SECRET_VALUE_RE.some((pattern) => pattern.test(value));
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

function createContext() {
  const codes = new Set();
  let redactions = 0;
  let truncated = false;
  return {
    flag(code) {
      if (codes.size < MERGE_TRAIN_MISSION_VIEW_LIMITS.maxDiagnostics) codes.add(code);
    },
    redact(code) {
      redactions += 1;
      this.flag(code);
    },
    truncate() {
      truncated = true;
    },
    diagnostics() {
      return {
        codes: [...codes].sort(compareStrings),
        redactions,
        truncated,
      };
    },
  };
}

function safeText(value, ctx, code, { max = MERGE_TRAIN_MISSION_VIEW_LIMITS.maxTextLength } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max || CONTROL_RE.test(trimmed) || !SAFE_TEXT_RE.test(trimmed)
    || looksSecretLike(trimmed)) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return trimmed;
}

function safeId(value, ctx, code, { max = 120 } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max || CONTROL_RE.test(trimmed) || !SAFE_ID_RE.test(trimmed)
    || looksSecretLike(trimmed)) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return trimmed;
}

function safeCode(value, ctx, code) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > 80 || CONTROL_RE.test(trimmed) || !SAFE_CODE_RE.test(trimmed)
    || looksSecretLike(trimmed)) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return trimmed;
}

function safeDigest(value, ctx, code) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  const trimmed = value.trim();
  if (!DIGEST_RE.test(trimmed) || looksSecretLike(trimmed)) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return trimmed;
}

function safeSha(value, ctx, code) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  const trimmed = value.trim();
  if (!SHA_RE.test(trimmed) || looksSecretLike(trimmed)) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return trimmed.toLowerCase();
}

function safeTime(value, ctx, code) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 64) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return new Date(ms).toISOString();
}

function safeCount(value, ctx, code, { max = 1_000_000_000 } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return value;
}

function safeBool(value, ctx, code) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') {
    ctx.redact(code);
    return UNAVAILABLE;
  }
  return value;
}

function shortOf(value) {
  if (typeof value === 'string' && SHA_RE.test(value)) return value.slice(0, 12);
  if (value === UNAVAILABLE) return UNAVAILABLE;
  return null;
}

function zeroCounts() {
  return { queued: 0, integrating: 0, integrated: 0, conflict: 0, rejected: 0, unknown: 0 };
}

function emptyVerdicts() {
  return { pass: 0, fail: 0, not_evaluated: 0, unknown: 0 };
}

function emptyPendingSeals() {
  return {
    exposed: false,
    source: null,
    state: 'unavailable',
    count: null,
    validCount: null,
    invalidCount: null,
    returned: 0,
    truncated: false,
    validationScope: 'structural_only',
    seals: [],
    reasonCodes: ['pending_seals_not_exposed'],
  };
}

function emptyModel(nowIso) {
  return {
    schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA,
    version: MERGE_TRAIN_MISSION_VIEW_VERSION,
    sourceSchema: null,
    readOnly: true,
    actionsAvailable: false,
    state: 'unavailable',
    reasonCodes: [],
    now: nowIso ?? null,
    mode: {
      providerConfigured: null,
      missingProducers: [],
      mergeTrainGate: null,
      w781GovernedAlways: null,
      localCIGateMode: null,
      lifecycleEvidencePolicy: null,
      lifecycleEvidenceCompat: null,
      lifecycleEvidenceRequired: null,
    },
    queue: {
      digest: null,
      countsByStatus: zeroCounts(),
      totalQueues: 0,
      returnedQueues: 0,
      queuesTruncated: false,
      totalCandidates: 0,
      returnedCandidates: 0,
      truncated: false,
      queues: [],
      candidates: [],
    },
    composedReview: {
      required: null,
      exists: false,
      state: 'unavailable',
      invalidReasons: [],
      latest: null,
    },
    deliveryEvidence: {
      requiredForGovernedDelivery: null,
      state: 'unavailable',
      invalidReasons: [],
      latest: null,
    },
    pendingSeals: emptyPendingSeals(),
    lastRun: null,
    alerts: [],
    blockers: [],
    ownerRoutes: MERGE_TRAIN_OWNER_ROUTES,
    diagnostics: { codes: [], redactions: 0, truncated: false },
  };
}

function parseNowOption(value, ctx) {
  if (value === undefined || value === null) return null;
  let ms = Number.NaN;
  if (typeof value === 'number') ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && value.length <= 64) ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    ctx.flag('now_invalid');
    return null;
  }
  return { ms, iso: new Date(ms).toISOString() };
}

function unavailableResult(code, options) {
  const ctx = createContext();
  ctx.flag(code);
  let now = null;
  try { now = parseNowOption(options?.now, ctx); } catch { now = null; }
  const model = emptyModel(now?.iso ?? null);
  model.state = 'unavailable';
  model.reasonCodes = [code];
  model.alerts = [{ code: 'status_unavailable', severity: 'critical' }];
  model.blockers = [{
    code: 'status_unavailable',
    severity: 'critical',
    needed: 'valid_owner_status_payload',
    routeId: null,
  }];
  model.diagnostics = ctx.diagnostics();
  return deepFreeze(model);
}

function measureBytes(value) {
  const json = JSON.stringify(value === undefined ? null : value);
  if (typeof json !== 'string') throw new Error('unserializable');
  return new TextEncoder().encode(json).length;
}

function limitList(values, max, ctx) {
  if (values.length <= max) return values;
  ctx.truncate();
  return values.slice(0, max);
}

function projectIdList(value, ctx, code) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    ctx.redact(code);
    return [];
  }
  const ids = [];
  for (const item of value) {
    const id = safeId(item, ctx, code);
    if (typeof id === 'string' && id !== UNAVAILABLE) ids.push(id);
  }
  return uniqueSorted(ids);
}

function projectCodeList(value, ctx, code, max) {
  if (!Array.isArray(value)) {
    if (value !== undefined && value !== null) ctx.redact(code);
    return [];
  }
  const codes = [];
  for (const item of value.slice(0, max * 2)) {
    const safe = safeCode(item, ctx, code);
    if (typeof safe === 'string' && safe !== UNAVAILABLE) codes.push(safe);
  }
  return uniqueSorted(codes).slice(0, max);
}

function projectMissingProducers(value, ctx) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    ctx.redact('missing_producers_invalid');
    return [];
  }
  const producers = [];
  for (const item of value.slice(0, 32)) {
    const code = safeCode(item, ctx, 'missing_producer_invalid');
    if (typeof code === 'string' && code !== UNAVAILABLE) producers.push(code);
  }
  return limitList(uniqueSorted(producers), 8, ctx);
}

function projectMode(rawStatus, evidenceRequiredFallback, ctx) {
  const providerConfigured = safeBool(rawStatus.configured, ctx, 'provider_configured_invalid');
  const missingProducers = projectMissingProducers(rawStatus.missingProducers, ctx);
  const rawGate = rawStatus.mergeTrainGate;
  let mergeTrainGate = null;
  let w781GovernedAlways = null;
  if (rawGate !== undefined && rawGate !== null) {
    if (rawGate === 'w781-governed-always') {
      mergeTrainGate = rawGate;
      w781GovernedAlways = true;
    } else if (typeof rawGate === 'string') {
      ctx.flag('merge_train_gate_unexpected');
      mergeTrainGate = UNAVAILABLE;
      w781GovernedAlways = false;
    } else {
      ctx.flag('merge_train_gate_unexpected');
      mergeTrainGate = UNAVAILABLE;
    }
  }
  const rawPolicy = rawStatus.evidenceGatePolicy;
  let lifecycleEvidencePolicy = null;
  if (rawPolicy === 'governed' || rawPolicy === 'compat') lifecycleEvidencePolicy = rawPolicy;
  else if (rawPolicy !== undefined && rawPolicy !== null) {
    ctx.flag('evidence_gate_policy_unexpected');
    lifecycleEvidencePolicy = 'unknown';
  }
  const lifecycleEvidenceCompat = lifecycleEvidencePolicy === 'compat'
    ? true : (lifecycleEvidencePolicy === 'governed' ? false : null);
  const localCIGateMode = safeCode(rawStatus.localCIMergeGateMode, ctx, 'local_ci_gate_mode_invalid');
  return {
    providerConfigured,
    missingProducers,
    mergeTrainGate,
    w781GovernedAlways,
    localCIGateMode,
    lifecycleEvidencePolicy,
    lifecycleEvidenceCompat,
    lifecycleEvidenceRequired: evidenceRequiredFallback,
  };
}

function projectQueue(rawStatus, ctx, outcomeById) {
  const rawQueuesIn = rawStatus.queues;
  let queuesKnown = true;
  let rawQueues = [];
  if (rawQueuesIn === undefined || rawQueuesIn === null) {
    queuesKnown = false;
    ctx.flag('queues_unavailable');
  } else if (!Array.isArray(rawQueuesIn)) {
    queuesKnown = false;
    ctx.flag('queues_unavailable');
  } else {
    rawQueues = rawQueuesIn;
  }

  const countsByStatus = zeroCounts();
  let totalCandidates = 0;
  const sanitizedQueues = [];

  for (let qIndex = 0; qIndex < rawQueues.length; qIndex += 1) {
    const rawQueue = rawQueues[qIndex];
    if (!isRecord(rawQueue)) {
      ctx.flag('queue_entry_invalid');
      continue;
    }
    const key = safeText(rawQueue.key, ctx, 'queue_key_invalid', { max: 320 });
    const targetRaw = isRecord(rawQueue.target) ? rawQueue.target : {};
    const repository = safeText(targetRaw.repository, ctx, 'queue_repository_invalid', { max: 320 });
    const targetBranch = safeId(targetRaw.targetBranch, ctx, 'queue_target_branch_invalid');
    const baseSha = safeSha(rawQueue.baseSha, ctx, 'queue_base_sha_invalid');
    const baseGeneration = safeCount(rawQueue.baseGeneration, ctx, 'queue_base_generation_invalid');
    const seq = safeCount(rawQueue.seq, ctx, 'queue_seq_invalid');
    const rawCandidates = Array.isArray(rawQueue.candidates) ? rawQueue.candidates : [];
    if (rawQueue.candidates !== undefined && rawQueue.candidates !== null && !Array.isArray(rawQueue.candidates)) {
      ctx.flag('queue_candidates_invalid');
    }
    totalCandidates += rawCandidates.length;
    const queueCounts = zeroCounts();
    const entries = [];
    for (let i = 0; i < rawCandidates.length; i += 1) {
      const rawCandidate = rawCandidates[i];
      let candidateId = UNAVAILABLE;
      let branch = null;
      let commitSha = null;
      let status = 'unknown';
      let reason = null;
      let stage = null;
      let findingCodes = [];
      let disposition = null;
      let runId = null;
      if (!isRecord(rawCandidate)) {
        ctx.flag('candidate_entry_invalid');
      } else {
        candidateId = safeId(rawCandidate.candidateId ?? rawCandidate.id, ctx, 'candidate_id_invalid') ?? UNAVAILABLE;
        branch = safeId(rawCandidate.branch, ctx, 'candidate_branch_invalid');
        commitSha = safeSha(rawCandidate.candidateSha, ctx, 'candidate_sha_invalid');
        const rawStatusValue = rawCandidate.status;
        if (CANDIDATE_STATUSES.includes(rawStatusValue)) status = rawStatusValue;
        else if (rawStatusValue !== undefined && rawStatusValue !== null) ctx.flag('candidate_status_unknown');
        const outcome = candidateId !== UNAVAILABLE ? outcomeById.get(candidateId) : null;
        if (outcome) {
          disposition = outcome.disposition;
          stage = outcome.stage;
          findingCodes = outcome.findingCodes;
          runId = outcome.runId;
          if (typeof outcome.reason === 'string' && outcome.reason !== UNAVAILABLE) reason = outcome.reason;
        }
        if (reason === null) {
          const rawReason = rawCandidate.reason ?? rawCandidate.isolationReason
            ?? (isRecord(rawCandidate.conflict) ? rawCandidate.conflict.code : null);
          const safeReason = safeCode(rawReason, ctx, 'candidate_reason_invalid');
          if (typeof safeReason === 'string' && safeReason !== UNAVAILABLE) reason = safeReason;
          else if (status === 'conflict') reason = 'conflict';
          else if (status === 'rejected') reason = 'rejected';
          else if (status === 'integrated') reason = 'integrated';
        }
      }
      countsByStatus[status] += 1;
      queueCounts[status] += 1;
      entries.push({
        queueKey: key,
        candidateId,
        branch,
        targetBranch,
        commitShortSha: shortOf(commitSha),
        status,
        reason,
        stage,
        findingCodes,
        disposition,
        runId,
        position: i,
      });
    }
    sanitizedQueues.push({
      key,
      repository,
      targetBranch,
      baseSha,
      baseShaShort: shortOf(baseSha),
      baseGeneration,
      seq,
      candidateCount: entries.length,
      countsByStatus: queueCounts,
      entries,
    });
  }

  sanitizedQueues.sort((a, b) => {
    const byKey = compareStrings(String(a.key ?? ''), String(b.key ?? ''));
    if (byKey !== 0) return byKey;
    const byRepo = compareStrings(String(a.repository ?? ''), String(b.repository ?? ''));
    if (byRepo !== 0) return byRepo;
    const byBranch = compareStrings(String(a.targetBranch ?? ''), String(b.targetBranch ?? ''));
    if (byBranch !== 0) return byBranch;
    return 0;
  });

  const returnedQueues = limitList(sanitizedQueues, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxQueues, ctx);
  const flatCandidates = [];
  let remaining = MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidates;
  const queues = [];
  for (const queue of returnedQueues) {
    const take = Math.max(0, Math.min(queue.entries.length, remaining));
    remaining -= take;
    const sliced = queue.entries.slice(0, take);
    if (take < queue.entries.length) ctx.truncate();
    flatCandidates.push(...sliced);
    queues.push({
      key: queue.key,
      repository: queue.repository,
      targetBranch: queue.targetBranch,
      baseSha: queue.baseSha,
      baseShaShort: queue.baseShaShort,
      baseGeneration: queue.baseGeneration,
      seq: queue.seq,
      candidateCount: queue.candidateCount,
      returnedCandidates: sliced.length,
      countsByStatus: queue.countsByStatus,
      candidates: sliced,
    });
  }
  const queueDigest = safeDigest(rawStatus.queueDigest, ctx, 'queue_digest_invalid');
  const truncated = flatCandidates.length < totalCandidates;
  return {
    queuesKnown,
    queue: {
      digest: queueDigest,
      countsByStatus,
      totalQueues: rawQueuesIn !== undefined && rawQueuesIn !== null && Array.isArray(rawQueuesIn)
        ? rawQueuesIn.length : 0,
      returnedQueues: queues.length,
      queuesTruncated: queues.length < rawQueues.length,
      totalCandidates,
      returnedCandidates: flatCandidates.length,
      truncated,
      queues,
      candidates: flatCandidates,
    },
  };
}

function projectComposedReview(rawStatus, ctx, now, queueDigest, queuedCount, queuesKnown) {
  const rawReview = rawStatus.composedReview;
  const base = {
    required: null,
    exists: false,
    state: 'unavailable',
    invalidReasons: [],
    latest: null,
  };
  if (!isRecord(rawReview)) {
    ctx.flag('composed_review_unavailable');
    return base;
  }
  if (rawReview.required === 'owner-explicit-exact-queue-state') base.required = true;
  else if (rawReview.required === false) base.required = false;
  else if (rawReview.required !== undefined && rawReview.required !== null) {
    ctx.flag('composed_review_required_unexpected');
  }
  const rawLatest = rawReview.latest;
  if (rawLatest !== undefined && rawLatest !== null && !isRecord(rawLatest)) {
    ctx.flag('composed_review_latest_invalid');
  }
  if (!isRecord(rawLatest)) {
    if (!queuesKnown) return base;
    if (queuedCount > 0) {
      return {
        ...base,
        state: 'pending',
        invalidReasons: ['composed_review_missing'],
      };
    }
    return { ...base, state: 'not_required', invalidReasons: [] };
  }

  const authorizationId = safeId(rawLatest.authorizationId, ctx, 'composed_review_authorization_id_invalid');
  const approvedAt = safeTime(rawLatest.approvedAt, ctx, 'composed_review_approved_at_invalid');
  const expiresAt = safeTime(rawLatest.expiresAt, ctx, 'composed_review_expires_at_invalid');
  const reviewQueueDigest = safeDigest(rawLatest.queueDigest, ctx, 'composed_review_queue_digest_invalid');
  const candidateIds = limitList(
    projectIdList(rawLatest.candidateIds, ctx, 'composed_review_candidate_ids_invalid'),
    MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds,
    ctx,
  );
  const approvedMs = typeof approvedAt === 'string' && approvedAt !== UNAVAILABLE ? Date.parse(approvedAt) : null;
  const expiresMs = typeof expiresAt === 'string' && expiresAt !== UNAVAILABLE ? Date.parse(expiresAt) : null;
  const digestMatches = typeof reviewQueueDigest === 'string' && reviewQueueDigest !== UNAVAILABLE
    && typeof queueDigest === 'string' && queueDigest !== UNAVAILABLE
    ? reviewQueueDigest === queueDigest
    : null;

  const invalidReasons = [];
  if (approvedMs === null) invalidReasons.push('composed_review_approval_time_invalid');
  if (expiresMs === null) invalidReasons.push('composed_review_expiry_invalid');
  if (digestMatches === false) invalidReasons.push('composed_review_queue_digest_mismatch');
  if (digestMatches === null) invalidReasons.push('composed_review_queue_digest_unavailable');
  let ttlRemainingMs = null;
  if (now && expiresMs !== null) ttlRemainingMs = Math.max(0, expiresMs - now.ms);
  if (now) {
    if (expiresMs !== null && now.ms >= expiresMs) invalidReasons.push('composed_review_expired');
    else if (approvedMs !== null && now.ms < approvedMs) invalidReasons.push('composed_review_not_yet_valid');
  }
  invalidReasons.sort(compareStrings);
  let state;
  if (invalidReasons.includes('composed_review_expired')) state = 'expired';
  else if (invalidReasons.includes('composed_review_not_yet_valid')) state = 'pending';
  else if (invalidReasons.length > 0) state = 'invalid';
  else if (!now) state = 'unknown';
  else state = 'valid';

  return {
    required: base.required,
    exists: true,
    state,
    invalidReasons,
    latest: {
      authorizationId,
      approvedAt,
      expiresAt,
      ttlRemainingMs,
      candidateIds,
      candidateCount: candidateIds.length,
      queueDigestMatches: digestMatches,
    },
  };
}

function mappedCount(rawCount, rawArray, ctx, code) {
  if (rawCount !== undefined && rawCount !== null) return safeCount(rawCount, ctx, code);
  if (Array.isArray(rawArray)) return Math.min(rawArray.length, 1_000_000);
  return null;
}

function projectDeliveryEvidence(rawStatus, ctx, now, queueDigest, composedLatestId, policyRequiredFallback) {
  const rawEvidence = rawStatus.deliveryEvidence;
  const base = {
    requiredForGovernedDelivery: null,
    state: 'unavailable',
    invalidReasons: [],
    latest: null,
  };
  if (!isRecord(rawEvidence)) {
    ctx.flag('delivery_evidence_unavailable');
    base.requiredForGovernedDelivery = policyRequiredFallback;
    return base;
  }
  let required = null;
  if (typeof rawEvidence.requiredForGovernedDelivery === 'boolean') required = rawEvidence.requiredForGovernedDelivery;
  else if (rawEvidence.requiredForGovernedDelivery !== undefined && rawEvidence.requiredForGovernedDelivery !== null) {
    ctx.flag('delivery_evidence_required_flag_invalid');
    required = policyRequiredFallback;
  } else required = policyRequiredFallback;
  base.requiredForGovernedDelivery = required;

  const rawLatest = rawEvidence.latest;
  if (rawLatest !== undefined && rawLatest !== null && !isRecord(rawLatest)) {
    ctx.flag('delivery_evidence_latest_invalid');
  }
  if (!isRecord(rawLatest)) {
    if (required === true) {
      return {
        ...base,
        state: 'pending',
        invalidReasons: ['delivery_evidence_missing'],
      };
    }
    if (required === false) {
      return { ...base, state: 'not_required', invalidReasons: [] };
    }
    return { ...base, state: 'unknown', invalidReasons: [] };
  }

  const authorizationId = safeId(rawLatest.authorizationId, ctx, 'delivery_evidence_authorization_id_invalid');
  const reviewAuthorizationId = safeId(rawLatest.reviewAuthorizationId, ctx, 'delivery_evidence_review_authorization_id_invalid');
  const approvedAt = safeTime(rawLatest.approvedAt, ctx, 'delivery_evidence_approved_at_invalid');
  const expiresAt = safeTime(rawLatest.expiresAt, ctx, 'delivery_evidence_expires_at_invalid');
  const evidenceQueueDigest = safeDigest(rawLatest.queueDigest, ctx, 'delivery_evidence_queue_digest_invalid');
  const candidateIds = limitList(
    projectIdList(rawLatest.candidateIds, ctx, 'delivery_evidence_candidate_ids_invalid'),
    MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds,
    ctx,
  );
  const criterionMappingCount = mappedCount(
    rawLatest.criterionMappingCount, rawLatest.criteria, ctx, 'delivery_evidence_criterion_mapping_count_invalid',
  );
  const negativeControlCount = mappedCount(
    rawLatest.negativeControlCount, rawLatest.negativeControls, ctx, 'delivery_evidence_negative_control_count_invalid',
  );
  const approvedMs = typeof approvedAt === 'string' && approvedAt !== UNAVAILABLE ? Date.parse(approvedAt) : null;
  const expiresMs = typeof expiresAt === 'string' && expiresAt !== UNAVAILABLE ? Date.parse(expiresAt) : null;
  const digestMatches = typeof evidenceQueueDigest === 'string' && evidenceQueueDigest !== UNAVAILABLE
    && typeof queueDigest === 'string' && queueDigest !== UNAVAILABLE
    ? evidenceQueueDigest === queueDigest
    : null;
  let reviewMatches = null;
  if (typeof reviewAuthorizationId === 'string' && reviewAuthorizationId !== UNAVAILABLE
    && typeof composedLatestId === 'string' && composedLatestId !== UNAVAILABLE) {
    reviewMatches = reviewAuthorizationId === composedLatestId;
  }

  const invalidReasons = [];
  if (approvedMs === null) invalidReasons.push('delivery_evidence_approval_time_invalid');
  if (expiresMs === null) invalidReasons.push('delivery_evidence_expiry_invalid');
  if (digestMatches === false) invalidReasons.push('delivery_evidence_queue_digest_mismatch');
  if (digestMatches === null) invalidReasons.push('delivery_evidence_queue_digest_unavailable');
  if (reviewMatches === false) invalidReasons.push('delivery_evidence_review_mismatch');
  let ttlRemainingMs = null;
  if (now && expiresMs !== null) ttlRemainingMs = Math.max(0, expiresMs - now.ms);
  if (now) {
    if (expiresMs !== null && now.ms >= expiresMs) invalidReasons.push('delivery_evidence_expired');
    else if (approvedMs !== null && now.ms < approvedMs) invalidReasons.push('delivery_evidence_not_yet_valid');
  }
  invalidReasons.sort(compareStrings);
  let latestState;
  if (invalidReasons.includes('delivery_evidence_expired')) latestState = 'expired';
  else if (invalidReasons.includes('delivery_evidence_not_yet_valid')) latestState = 'pending';
  else if (invalidReasons.length > 0) latestState = 'invalid';
  else if (!now) latestState = 'unknown';
  else latestState = 'valid';

  let state;
  if (required === false) state = 'not_required';
  else if (required === true) state = latestState;
  else state = latestState;

  const latest = {
    authorizationId,
    reviewAuthorizationId,
    approvedAt,
    expiresAt,
    ttlRemainingMs,
    state: latestState,
    queueDigestMatches: digestMatches,
    reviewAuthorizationMatches: reviewMatches,
    candidateIds,
    candidateCount: candidateIds.length,
    criterionMappingCount,
    negativeControlCount,
  };
  return {
    requiredForGovernedDelivery: required,
    state,
    invalidReasons,
    latest,
  };
}

function projectPendingSeals(options, rawStatus, ctx) {
  let source = null;
  let origin = null;
  if (options.pendingSeals !== undefined && options.pendingSeals !== null) {
    if (Array.isArray(options.pendingSeals)) {
      source = options.pendingSeals;
      origin = 'caller_supplied';
    } else {
      ctx.flag('pending_seals_option_invalid');
    }
  } else if (rawStatus.pendingSeals !== undefined && rawStatus.pendingSeals !== null) {
    if (Array.isArray(rawStatus.pendingSeals)) {
      source = rawStatus.pendingSeals;
      origin = 'status';
    } else {
      ctx.flag('pending_seals_status_invalid');
    }
  }
  if (!source) return emptyPendingSeals();

  const total = source.length;
  const projected = [];
  let validCount = 0;
  let invalidCount = 0;
  for (const rawSeal of source) {
    const validationCodes = [];
    let pendingId = UNAVAILABLE;
    let candidateId = null;
    let runId = null;
    let trainId = null;
    let round = null;
    let appliedCommitSha = null;
    let gateCapturedAt = null;
    let authorizationExpiresAt = null;
    if (!isRecord(rawSeal)) {
      validationCodes.push('pending_seal_record_invalid');
    } else {
      pendingId = safeId(rawSeal.pendingId ?? rawSeal.id, ctx, 'pending_seal_id_invalid') ?? UNAVAILABLE;
      if (pendingId === UNAVAILABLE || pendingId === null) validationCodes.push('pending_seal_missing_id');
      if (rawSeal.schema !== MERGE_TRAIN_PENDING_SEAL_SCHEMA) validationCodes.push('pending_seal_schema_invalid');
      if (rawSeal.status !== undefined && rawSeal.status !== null && rawSeal.status !== 'pending') {
        validationCodes.push('pending_seal_status_invalid');
      }
      trainId = safeId(rawSeal.trainId, ctx, 'pending_seal_train_id_invalid');
      round = safeCount(rawSeal.round, ctx, 'pending_seal_round_invalid');
      candidateId = safeId(rawSeal.candidateId, ctx, 'pending_seal_candidate_id_invalid');
      runId = safeId(rawSeal.runId, ctx, 'pending_seal_run_id_invalid');
      appliedCommitSha = safeSha(rawSeal.appliedCommitSha, ctx, 'pending_seal_applied_commit_invalid');
      const appliedTreeHash = safeSha(rawSeal.appliedTreeHash, ctx, 'pending_seal_applied_tree_invalid');
      const parentSha = safeSha(rawSeal.parentSha, ctx, 'pending_seal_parent_sha_invalid');
      const sourceCommitSha = safeSha(rawSeal.sourceCommitSha, ctx, 'pending_seal_source_commit_invalid');
      const sourceTreeHash = safeSha(rawSeal.sourceTreeHash, ctx, 'pending_seal_source_tree_invalid');
      const queueDigestBefore = safeDigest(rawSeal.queueDigestBefore, ctx, 'pending_seal_queue_digest_invalid');
      const missingBinding = [
        trainId, round, candidateId, runId, appliedCommitSha, appliedTreeHash, parentSha,
        sourceCommitSha, sourceTreeHash, queueDigestBefore,
      ].some((value) => value === null || value === UNAVAILABLE);
      if (missingBinding) validationCodes.push('pending_seal_missing_binding');
      gateCapturedAt = safeTime(rawSeal.gateCapturedAt, ctx, 'pending_seal_gate_captured_at_invalid');
      authorizationExpiresAt = safeTime(rawSeal.authorizationExpiresAt, ctx, 'pending_seal_authorization_expires_at_invalid');
      const authorizationApprovedAt = safeTime(rawSeal.authorizationApprovedAt, ctx, 'pending_seal_authorization_approved_at_invalid');
      const capturedMs = typeof gateCapturedAt === 'string' && gateCapturedAt !== UNAVAILABLE ? Date.parse(gateCapturedAt) : null;
      const expiresMs = typeof authorizationExpiresAt === 'string' && authorizationExpiresAt !== UNAVAILABLE ? Date.parse(authorizationExpiresAt) : null;
      const approvedMs = typeof authorizationApprovedAt === 'string' && authorizationApprovedAt !== UNAVAILABLE ? Date.parse(authorizationApprovedAt) : null;
      if (capturedMs === null || expiresMs === null) {
        validationCodes.push('pending_seal_capture_time_invalid');
      } else {
        if (capturedMs >= expiresMs) validationCodes.push('pending_seal_expired_at_capture');
        if (approvedMs !== null && approvedMs > capturedMs + 60_000) validationCodes.push('pending_seal_capture_before_approval');
      }
    }
    const codes = uniqueSorted(validationCodes);
    const validation = codes.length === 0 ? 'structurally_valid' : 'invalid';
    if (validation === 'structurally_valid') validCount += 1;
    else invalidCount += 1;
    projected.push({
      pendingId,
      candidateId,
      runId,
      trainId,
      round,
      appliedCommitSha,
      commitShortSha: shortOf(appliedCommitSha),
      gateCapturedAt,
      authorizationExpiresAt,
      validation,
      validationCodes: codes,
    });
  }
  projected.sort((a, b) => {
    const byPending = compareStrings(String(a.pendingId ?? ''), String(b.pendingId ?? ''));
    if (byPending !== 0) return byPending;
    const byCandidate = compareStrings(String(a.candidateId ?? ''), String(b.candidateId ?? ''));
    if (byCandidate !== 0) return byCandidate;
    return compareStrings(String(a.appliedCommitSha ?? ''), String(b.appliedCommitSha ?? ''));
  });
  const seals = limitList(projected, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxSeals, ctx);
  let state = 'none';
  if (invalidCount > 0) state = 'invalid';
  else if (total > 0) state = 'present';
  return {
    exposed: true,
    source: origin,
    state,
    count: total,
    validCount,
    invalidCount,
    returned: seals.length,
    truncated: seals.length < total,
    validationScope: 'structural_only',
    seals,
    reasonCodes: [],
  };
}

function projectEvidenceGate(options, ctx) {
  const unavailable = {
    state: 'unavailable',
    verdicts: emptyVerdicts(),
    total: 0,
    reasonCodes: ['evidence_gate_verdicts_unavailable'],
  };
  if (options.runSummaries === undefined || options.runSummaries === null) return unavailable;
  if (!Array.isArray(options.runSummaries)) {
    ctx.flag('run_summaries_invalid');
    return unavailable;
  }
  const verdicts = emptyVerdicts();
  const limit = Math.min(options.runSummaries.length, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxRunSummaries);
  if (options.runSummaries.length > limit) ctx.truncate();
  for (const summary of options.runSummaries.slice(0, limit)) {
    let verdict;
    if (typeof summary === 'string') verdict = summary;
    else if (isRecord(summary)) {
      if (isRecord(summary.evidenceGate)) verdict = summary.evidenceGate.verdict;
      else verdict = summary.evidenceGateVerdict ?? summary.verdict ?? null;
    } else {
      ctx.flag('run_summary_invalid');
      verdicts.unknown += 1;
      continue;
    }
    if (verdict === undefined || verdict === null) verdicts.not_evaluated += 1;
    else if (verdict === 'pass') verdicts.pass += 1;
    else if (typeof verdict === 'string' && FAILING_VERDICTS.has(verdict)) verdicts.fail += 1;
    else verdicts.unknown += 1;
  }
  return {
    state: 'available',
    verdicts,
    total: verdicts.pass + verdicts.fail + verdicts.not_evaluated + verdicts.unknown,
    reasonCodes: [],
  };
}

function projectLastRun(options, rawStatus, ctx) {
  const rawLast = options.lastRun !== undefined && options.lastRun !== null
    ? options.lastRun
    : rawStatus.lastRun;
  if (rawLast === undefined || rawLast === null) {
    return { lastRun: null, outcomeById: new Map() };
  }
  if (!isRecord(rawLast)) {
    ctx.flag('last_run_invalid');
    return { lastRun: null, outcomeById: new Map() };
  }
  const trainRaw = isRecord(rawLast.train) ? rawLast.train : {};
  const trainId = safeId(
    trainRaw.lastAttemptedTrainId ?? rawLast.trainId ?? null,
    ctx,
    'last_run_train_id_invalid',
  );
  let status = null;
  if (TRAIN_STATUSES.includes(trainRaw.status)) status = trainRaw.status;
  else if (trainRaw.status !== undefined && trainRaw.status !== null) {
    ctx.flag('last_run_status_unknown');
    status = 'unknown';
  }
  const stopReason = safeCode(trainRaw.stopReason, ctx, 'last_run_stop_reason_invalid');
  const rounds = safeCount(trainRaw.rounds ?? rawLast.rounds, ctx, 'last_run_rounds_invalid');
  const ciRuns = safeCount(trainRaw.ciRuns ?? rawLast.ciRuns, ctx, 'last_run_ci_runs_invalid');
  const idempotent = safeBool(rawLast.idempotent, ctx, 'last_run_idempotent_invalid');
  const at = safeTime(rawLast.at, ctx, 'last_run_at_invalid');
  const queueDigestBefore = safeDigest(rawLast.queueDigestBefore, ctx, 'last_run_queue_digest_before_invalid');
  const queueDigestAfter = safeDigest(rawLast.queueDigestAfter, ctx, 'last_run_queue_digest_after_invalid');
  let durationMs = null;
  if (rawLast.durationMs !== undefined && rawLast.durationMs !== null) {
    if (typeof rawLast.durationMs === 'number' && Number.isFinite(rawLast.durationMs)
      && rawLast.durationMs >= 0 && rawLast.durationMs <= MERGE_TRAIN_MISSION_VIEW_LIMITS.maxDurationMs) {
      durationMs = Math.round(rawLast.durationMs);
    } else {
      ctx.redact('last_run_duration_invalid');
    }
  }

  const rawCandidates = Array.isArray(rawLast.candidates) ? rawLast.candidates : [];
  if (rawLast.candidates !== undefined && rawLast.candidates !== null && !Array.isArray(rawLast.candidates)) {
    ctx.flag('last_run_candidates_invalid');
  }
  const outcomeById = new Map();
  const allOutcomes = [];
  for (const rawCandidate of rawCandidates) {
    if (!isRecord(rawCandidate)) {
      ctx.flag('last_run_candidate_invalid');
      continue;
    }
    const candidateId = safeId(rawCandidate.candidateId, ctx, 'last_run_candidate_id_invalid');
    if (typeof candidateId !== 'string' || candidateId === UNAVAILABLE) {
      ctx.flag('last_run_candidate_id_invalid');
      continue;
    }
    let disposition = null;
    if (CANDIDATE_DISPOSITIONS.includes(rawCandidate.disposition)) disposition = rawCandidate.disposition;
    else if (rawCandidate.disposition !== undefined && rawCandidate.disposition !== null) {
      ctx.flag('last_run_candidate_disposition_unknown');
      disposition = 'unknown';
    }
    let rawReason = rawCandidate.isolationReason ?? null;
    if (rawReason === null && Array.isArray(rawCandidate.reasonCodes) && rawCandidate.reasonCodes.length > 0) {
      const firstReason = rawCandidate.reasonCodes[0];
      rawReason = isRecord(firstReason) ? firstReason.code : firstReason;
    }
    const reason = safeCode(rawReason, ctx, 'last_run_candidate_reason_invalid')
      ?? (disposition !== null && disposition !== 'unknown' ? disposition : null);
    const stage = safeCode(rawCandidate.stage, ctx, 'last_run_candidate_stage_invalid');
    const findingCodes = projectCodeList(
      rawCandidate.findingCodes,
      ctx,
      'last_run_candidate_finding_codes_invalid',
      MERGE_TRAIN_MISSION_VIEW_LIMITS.maxFindingCodes,
    );
    const runId = safeId(rawCandidate.runId, ctx, 'last_run_candidate_run_id_invalid');
    const outcome = {
      candidateId,
      disposition,
      reason,
      stage,
      findingCodes,
      runId,
    };
    allOutcomes.push(outcome);
    outcomeById.set(candidateId, outcome);
  }
  allOutcomes.sort((a, b) => compareStrings(a.candidateId, b.candidateId));
  const candidateOutcomes = limitList(
    allOutcomes,
    MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateOutcomes,
    ctx,
  );

  const mergedFull = uniqueSorted([
    ...projectIdList(rawLast.mergedCandidates, ctx, 'last_run_merged_candidates_invalid'),
    ...projectIdList(trainRaw.mergedCandidates, ctx, 'last_run_merged_candidates_invalid'),
    ...allOutcomes.filter((item) => item.disposition === 'merged').map((item) => item.candidateId),
  ]);
  const isolatedFull = uniqueSorted([
    ...projectIdList(rawLast.isolatedCandidates, ctx, 'last_run_isolated_candidates_invalid'),
    ...projectIdList(trainRaw.isolatedCandidates, ctx, 'last_run_isolated_candidates_invalid'),
    ...allOutcomes.filter((item) => item.disposition === 'isolated').map((item) => item.candidateId),
  ]);
  const deferredFull = uniqueSorted([
    ...projectIdList(rawLast.deferredCandidates, ctx, 'last_run_deferred_candidates_invalid'),
    ...allOutcomes.filter((item) => item.disposition === 'deferred').map((item) => item.candidateId),
  ]);

  const rawDelivered = Array.isArray(rawLast.delivered) ? rawLast.delivered : [];
  const delivered = [];
  for (const item of rawDelivered) {
    if (!isRecord(item)) {
      ctx.flag('last_run_delivered_invalid');
      continue;
    }
    delivered.push({
      runId: safeId(item.runId, ctx, 'last_run_delivered_run_id_invalid'),
      candidateId: safeId(item.candidateId, ctx, 'last_run_delivered_candidate_id_invalid'),
      commitShortSha: shortOf(safeSha(item.integratedSha, ctx, 'last_run_delivered_sha_invalid')),
    });
  }
  delivered.sort((a, b) => {
    const byCandidate = compareStrings(String(a.candidateId ?? ''), String(b.candidateId ?? ''));
    if (byCandidate !== 0) return byCandidate;
    return compareStrings(String(a.runId ?? ''), String(b.runId ?? ''));
  });
  const deliveredOut = limitList(delivered, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds, ctx);

  const rawPending = Array.isArray(rawLast.deliveryPending) ? rawLast.deliveryPending : [];
  if (rawLast.deliveryPending !== undefined && rawLast.deliveryPending !== null
    && !Array.isArray(rawLast.deliveryPending)) {
    ctx.flag('last_run_delivery_pending_invalid');
  }
  const pendingList = [];
  for (const item of rawPending) {
    if (!isRecord(item)) {
      ctx.flag('last_run_delivery_pending_entry_invalid');
      continue;
    }
    pendingList.push({
      runId: safeId(item.runId, ctx, 'delivery_pending_run_id_invalid'),
      candidateId: safeId(item.candidateId, ctx, 'delivery_pending_candidate_id_invalid'),
      reason: safeCode(item.reason, ctx, 'delivery_pending_reason_invalid') ?? UNAVAILABLE,
    });
  }
  pendingList.sort((a, b) => {
    const byCandidate = compareStrings(String(a.candidateId ?? ''), String(b.candidateId ?? ''));
    if (byCandidate !== 0) return byCandidate;
    const byRun = compareStrings(String(a.runId ?? ''), String(b.runId ?? ''));
    if (byRun !== 0) return byRun;
    return compareStrings(String(a.reason ?? ''), String(b.reason ?? ''));
  });
  const deliveryPending = limitList(pendingList, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxDeliveryPending, ctx);
  const deliveryPendingReasons = uniqueSorted(
    pendingList.map((item) => item.reason).filter((reason) => typeof reason === 'string' && reason !== UNAVAILABLE),
  );
  const blockedRunCount = Array.isArray(rawLast.blockedRuns) ? rawLast.blockedRuns.length : null;

  const evidenceGate = projectEvidenceGate(options, ctx);
  const mergedCandidates = limitList(mergedFull, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds, ctx);
  const isolatedCandidates = limitList(isolatedFull, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds, ctx);
  const deferredCandidates = limitList(deferredFull, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds, ctx);

  const lastRun = {
    trainId,
    status,
    stopReason,
    rounds,
    ciRuns,
    idempotent,
    at,
    mergedCandidates,
    isolatedCandidates,
    deferredCandidates,
    counts: {
      merged: mergedFull.length,
      isolated: isolatedFull.length,
      deferred: deferredFull.length,
      delivered: rawDelivered.length,
      deliveryPending: rawPending.length,
    },
    candidates: candidateOutcomes,
    candidatesTruncated: candidateOutcomes.length < allOutcomes.length,
    delivered: deliveredOut,
    deliveryPending,
    deliveryPendingCount: rawPending.length,
    deliveryPendingReasons,
    deliveryPendingTruncated: deliveryPending.length < rawPending.length,
    blockedRunCount,
    queueDigestBefore,
    queueDigestAfter,
    evidenceGate,
    timings: {
      at,
      durationMs,
    },
  };
  return { lastRun, outcomeById };
}

function sortAlerts(list) {
  const seen = new Set();
  const unique = [];
  for (const item of list) {
    if (seen.has(item.code)) continue;
    seen.add(item.code);
    unique.push(item);
  }
  unique.sort((a, b) => {
    const bySeverity = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
    if (bySeverity !== 0) return bySeverity;
    return compareStrings(a.code, b.code);
  });
  return unique;
}

function deriveSignals(model) {
  const { mode, queue, composedReview, deliveryEvidence, pendingSeals, lastRun } = model;
  const queued = queue.countsByStatus.queued;
  const providerUnready = mode.providerConfigured === false
    || (mode.providerConfigured === true && mode.missingProducers.length > 0);
  const alerts = [];
  const blockers = [];
  const addAlert = (code, severity) => alerts.push({ code, severity });
  const addBlocker = (blocker) => blockers.push(blocker);

  if (providerUnready) {
    addAlert('provider_missing', 'critical');
    addBlocker({
      code: 'provider_unconfigured',
      severity: 'critical',
      needed: 'trusted_ci_config',
      routeId: null,
      missingProducers: [...mode.missingProducers],
    });
  }
  if (mode.lifecycleEvidencePolicy === 'compat' || mode.lifecycleEvidenceRequired === false) {
    addAlert('governed_compat_mode', 'warning');
  }

  const composedReasons = composedReview.invalidReasons ?? [];
  if (composedReview.latest?.state === 'expired' || composedReview.state === 'expired') {
    addAlert('composed_review_expired', 'warning');
  }
  if (queued > 0 && composedReview.state !== 'valid') {
    let alertCode = 'composed_review_unverifiable';
    let blockerCode = 'owner_composed_review_unverifiable';
    if (composedReview.state === 'expired') {
      alertCode = 'composed_review_expired';
      blockerCode = 'owner_composed_review_expired';
    } else if (composedReview.state === 'invalid') {
      alertCode = 'composed_review_invalid';
      blockerCode = 'owner_composed_review_invalid';
    } else if (composedReasons.includes('composed_review_missing')) {
      alertCode = 'composed_review_missing';
      blockerCode = 'owner_composed_review_required';
    } else if (composedReasons.includes('composed_review_not_yet_valid')) {
      alertCode = 'composed_review_not_yet_valid';
      blockerCode = 'owner_composed_review_not_yet_valid';
    }
    addAlert(alertCode, 'warning');
    addBlocker({
      code: blockerCode,
      severity: 'warning',
      needed: 'owner_explicit_composed_review',
      routeId: 'merge_train_review',
      reasonCodes: [...composedReview.invalidReasons],
    });
  }

  const evidenceReasons = deliveryEvidence.invalidReasons ?? [];
  if (deliveryEvidence.latest?.state === 'expired' || deliveryEvidence.state === 'expired') {
    addAlert('delivery_evidence_authorization_expired', 'warning');
  }
  if (deliveryEvidence.requiredForGovernedDelivery === true && deliveryEvidence.state !== 'valid') {
    let alertCode = 'delivery_evidence_invalid';
    let blockerCode = 'delivery_evidence_invalid';
    if (deliveryEvidence.state === 'expired') {
      alertCode = 'delivery_evidence_authorization_expired';
      blockerCode = 'delivery_evidence_expired';
    } else if (deliveryEvidence.state === 'unknown') {
      alertCode = 'delivery_evidence_unverifiable';
      blockerCode = 'delivery_evidence_unverifiable';
    } else if (deliveryEvidence.state === 'pending' && evidenceReasons.includes('delivery_evidence_missing')) {
      alertCode = 'delivery_evidence_required';
      blockerCode = 'delivery_evidence_required';
    } else if (deliveryEvidence.state === 'pending' && evidenceReasons.includes('delivery_evidence_not_yet_valid')) {
      alertCode = 'delivery_evidence_not_yet_valid';
      blockerCode = 'delivery_evidence_not_yet_valid';
    }
    addAlert(alertCode, 'warning');
    addBlocker({
      code: blockerCode,
      severity: 'warning',
      needed: 'owner_delivery_evidence_mapping',
      routeId: 'merge_train_delivery_evidence',
      reasonCodes: [...deliveryEvidence.invalidReasons],
    });
  }

  if (queue.countsByStatus.conflict > 0) {
    addAlert('queue_conflicts', 'warning');
    addBlocker({
      code: 'queue_candidates_conflict',
      severity: 'warning',
      needed: 'owner_conflict_resolution',
      routeId: null,
      count: queue.countsByStatus.conflict,
    });
  }
  if (lastRun && lastRun.deliveryPendingCount > 0) {
    addAlert('delivery_pending', 'critical');
    addBlocker({
      code: 'delivery_pending',
      severity: 'critical',
      needed: 'server_delivery_reconciliation',
      routeId: null,
      reasonCodes: [...lastRun.deliveryPendingReasons],
    });
  }
  if (pendingSeals.exposed && pendingSeals.count > 0) addAlert('pending_seals_present', 'warning');
  if (pendingSeals.exposed && pendingSeals.invalidCount > 0) {
    addAlert('pending_seals_invalid', 'critical');
    addBlocker({
      code: 'pending_seals_invalid',
      severity: 'critical',
      needed: 'server_pending_seal_reconciliation',
      routeId: null,
    });
  }
  if (lastRun) {
    if (lastRun.counts.isolated > 0) addAlert('isolated_candidates', 'warning');
    if (lastRun.counts.deferred > 0) addAlert('deferred_candidates', 'info');
    if (lastRun.status === 'blocked' || lastRun.status === 'failed' || lastRun.status === 'round_limit_exceeded') {
      addAlert('last_run_blocked', 'warning');
    }
    if (lastRun.evidenceGate.state === 'unavailable') {
      addAlert('evidence_gate_verdicts_unavailable', 'info');
    }
    if (lastRun.evidenceGate.verdicts.fail > 0) {
      addAlert('evidence_gate_verdicts_failed', 'warning');
    }
  }
  if (model.diagnostics.codes.length > 0) addAlert('status_degraded', 'info');

  return {
    alerts: sortAlerts(alerts),
    blockers: sortAlerts(blockers),
  };
}

/**
 * Project the owner-only merge-train status payload into a read-only, bounded,
 * content-free Mission Control view.
 *
 * @param {unknown} rawStatus owner `mergeTrainStatus()` payload.
 * @param {object} [options]
 * @param {string|number|Date|null} [options.now] explicit clock for TTL math.
 * @param {unknown[]} [options.pendingSeals] owner-supplied pending-seal snapshots
 *   (the current GET status does not expose them yet).
 * @param {unknown[]} [options.runSummaries] owner lifecycle-run summaries used
 *   only for `evidenceGate.verdict` counts (current GET status does not expose them).
 * @param {object|null} [options.lastRun] optional last-run summary override.
 * @returns {Readonly<object>} deep-frozen UI model (never throws on bad input).
 */
export function buildMergeTrainMissionView(rawStatus, options = {}) {
  try {
    if (!isRecord(options)) options = {};
    let bytes = 0;
    try {
      bytes += measureBytes(rawStatus);
      if (options.pendingSeals !== undefined) bytes += measureBytes(options.pendingSeals);
      if (options.runSummaries !== undefined) bytes += measureBytes(options.runSummaries);
      if (options.lastRun !== undefined) bytes += measureBytes(options.lastRun);
    } catch {
      return unavailableResult('status_unserializable', options);
    }
    if (bytes > MERGE_TRAIN_MISSION_VIEW_LIMITS.maxInputBytes) {
      return unavailableResult('status_oversized', options);
    }
    if (!isRecord(rawStatus)) return unavailableResult('status_invalid', options);
    if (rawStatus.schema !== MERGE_TRAIN_STATUS_SCHEMA || rawStatus.version !== 1) {
      return unavailableResult('status_schema_unsupported', options);
    }

    const ctx = createContext();
    const now = parseNowOption(options.now, ctx);
    const { lastRun, outcomeById } = projectLastRun(options, rawStatus, ctx);
    const { queue, queuesKnown } = projectQueue(rawStatus, ctx, outcomeById);
    const mode = projectMode(rawStatus, null, ctx); // placeholder required flag; updated below
    const composedReview = projectComposedReview(
      rawStatus, ctx, now, queue.digest, queue.countsByStatus.queued, queuesKnown,
    );
    const policyRequired = mode.lifecycleEvidencePolicy === 'governed'
      ? true : (mode.lifecycleEvidencePolicy === 'compat' ? false : null);
    const deliveryEvidence = projectDeliveryEvidence(
      rawStatus, ctx, now, queue.digest, composedReview.latest?.authorizationId ?? null, policyRequired,
    );
    mode.lifecycleEvidenceRequired = deliveryEvidence.requiredForGovernedDelivery;
    const pendingSeals = projectPendingSeals(options, rawStatus, ctx);
    const diagnostics = ctx.diagnostics();

    const model = {
      schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA,
      version: MERGE_TRAIN_MISSION_VIEW_VERSION,
      sourceSchema: MERGE_TRAIN_STATUS_SCHEMA,
      readOnly: true,
      actionsAvailable: false,
      state: diagnostics.codes.length > 0 || diagnostics.truncated ? 'degraded' : 'ready',
      reasonCodes: [...diagnostics.codes],
      now: now?.iso ?? null,
      mode,
      queue,
      composedReview,
      deliveryEvidence,
      pendingSeals,
      lastRun,
      alerts: [],
      blockers: [],
      ownerRoutes: MERGE_TRAIN_OWNER_ROUTES,
      diagnostics,
    };
    const signals = deriveSignals(model);
    model.alerts = signals.alerts;
    model.blockers = signals.blockers;
    return deepFreeze(model);
  } catch {
    return unavailableResult('status_projection_failed', options);
  }
}

// localModelQualityLedger.js — PURE, deterministic, evidence-based local-model
// quality qualification ledger for worker task classes.
//
// Task: DEVICE-B-LOCAL-MODEL-QUALITY-LEDGER · tree tree-5b69afa374319480
// Worker: w855 · Device B candidate only (local coordination evidence lives
// in reports/evidence/device-b-dev-r245-quality-ledger/).
//
// What this module does
// ---------------------
// evaluateLocalModelQuality({ now, model, observations, policy }) turns a
// caller-supplied list of measured quality observations into an explicit,
// fail-closed, per-model / per-task-class ledger plus a `qualifiedTaskClasses`
// array. The caller may pass that array (explicitly — nothing is auto-applied)
// as model.qualifiedTaskClasses into the existing, unchanged
// localModelConcurrencyPolicy.planLocalModelConcurrency quality gate.
//
// The measured w818 baseline (Device B, qwen2.5:0.5b, strict oracle) was
// 0/16 strict passes (0/4 in each of repo_summary, structured_extraction,
// review_prep and codegen). It qualifies nothing here.
//
// It is an evidence bookkeeper only: it never invokes a model, never reads or
// derives an observation, and never changes a qualification by model name.
// Model name / digest / task class / tier / harness provenance / age all
// matter, and the caller's policy thresholds are explicit inputs.
//
// Input
// -----
//   now          finite epoch-millisecond number (injected; required)
//   model        { id, digest? | version? } — the model whose ledger is
//                selected. id must be a non-empty trimmed string. digest (or
//                its alias version) is an optional non-empty identity string.
//   observations array (optional; omitted means []) of:
//                { id?, modelId, modelDigest?, taskClass, tier?, passed, total,
//                  strict, baseline?, harnessVersion?, recordedAt, source?, notes? }
//   policy       optional overrides for LOCAL_MODEL_QUALITY_LEDGER_POLICY
//
// Identity and isolation (fail closed)
// ------------------------------------
//   - Evidence belongs to one exact identity: modelId + modelDigest (a missing
//     digest only matches missing). A model whose id changed, or whose digest
//     differs, starts with an empty ledger; evidence never leaks across model
//     ids or across digests. Other identities stay visible, clearly marked
//     `selected: false`, in report.ledger — they are never merged.
//   - Evidence belongs to exactly one taskClass. A docs_prep observation can
//     never qualify codegen, structured_extraction or tool_driving.
//   - Every task class has an inherent riskTier:
//       low      repo_summary, docs_prep
//       standard review_prep, structured_extraction
//       high     codegen, tool_driving
//     An observation's optional `tier` is its evidence tier (it defaults to
//     the task class's own risk tier when omitted). Evidence tier below the
//     task-class risk tier is not admissible: e.g. a `tier: 'low'` codegen
//     observation cannot qualify high-risk codegen. There is no auto-upgrade.
//   - Unknown task classes, poor shapes, missing harness provenance and other
//     malformed records are excluded (listed in excludedObservations) and never
//     contribute. Invalid top-level input/policy throws a typed error.
//
// Strict / aggregate / threshold rules
// ------------------------------------
//   - requireStrict defaults to true: only `strict: true` observations are
//     admissible. Non-strict observations never qualify and never add samples
//     while requireStrict is true. Setting requireStrict:false is an explicit
//     caller opt-in that admits non-strict evidence.
//   - pass / total are summed over admissible observations only. The threshold
//     test is INTEGER based: ppm = floor(passed * 1_000_000 / total) and
//     passed * 1_000_000 >= total * round(minPassRate * 1_000_000), evaluated
//     with BigInt so an exact boundary (for example 3/4 vs 0.75) never wobbles
//     on floating point. passRatePpm is integer ppm; passRate is ppm/1e6.
//   - total must reach policy.minSamples; a task class with fewer admissible
//     samples is insufficient_data, never qualified.
//   - must also meet minPassRate; below it the class is unqualified.
//
// Age, TTL and disputed evidence
// ------------------------------
//   - now - recordedAt > maxAgeMs (or a recordedAt in the future) is stale:
//     that observation is excluded from the aggregate.
//   - The qualification itself expires: if the newest counted observation is
//     older than qualificationTtlMs at `now`, the class is stale. Boundaries
//     are inclusive: age === maxAgeMs and age === qualificationTtlMs are
//     fresh, one millisecond later is stale.
//   - Counted evidence carrying more than one (harnessVersion, baseline)
//     provenance pair is disputed and fails closed (never merged).
//   - An observation `id` is a dedupe key: identical repeats count once. When
//     the same id arrives with conflicting content, every copy is rejected and
//     the affected task-class bucket is disputed.
//
// Status precedence per task class
// --------------------------------
//   disputed (integrity conflict / conflicting harness provenance)
//   → insufficient_data (no observations)
//   → stale (no fresh observations)
//   → insufficient_data (no admissible strict or risk-tier evidence)
//   → disputed (conflicting harness provenance among admissible evidence)
//   → stale (qualification TTL exceeded)
//   → insufficient_data (fewer than minSamples)
//   → qualified (integer threshold met) / unqualified (below threshold)
//
// Output (deeply frozen, JSON-serialisable, no input mutation)
// ------------------------------------------------------------
//   qualifiedTaskClasses   task classes qualified for the selected model only
//   classes                six per-task-class bucket reports for that model
//                          (status, passed, total, passRatePpm, passRate,
//                          observationCount, oldest/newest recordedAt, reasons)
//   ledger                 every observed identity, selected or not, isolated
//   byStatus               { qualified, unqualified, insufficient_data,
//                            stale, disputed } → task class arrays
//   summary                threshold-pass totals and status counts
//   counts                 observation accounting / dedupe counts
//   excludedObservations   deterministic list of rejected observation records
//   policy                 the resolved, explicit policy
//   advisoryOnly: true, sideEffects: false, performsModelCalls: false,
//   readsClock: false, mutatesInputs: false
//   composition.appliesAutomatically: false — caller passes the array itself.
//
// What this module is NOT
// -----------------------
//   - ZERO imports: no fs, net, os, child_process, clock reads, randomness,
//     timers, environment reads or model calls. `now` is explicit input.
//   - Advisory only and side-effect free. It does not call
//     planLocalModelConcurrency, does not alter any model registry, does not
//     persist or schedule anything.
//   - No speedup / improvement / throughput claim is derived from pass rates.
//   - Deterministic: same input → same frozen JSON. Observation order does not
//     change the report; every list is canonical-sorted.
//
// Composition (explicit only)
// ---------------------------
//   const report = evaluateLocalModelQuality({ now, model, observations, policy });
//   const plan = planLocalModelConcurrency({
//     now, device,
//     model: { ...modelMetadata, qualifiedTaskClasses: report.qualifiedTaskClasses },
//     requests,
//   });
//   The ledger never calls the planner and the planner never calls the ledger.

export const LOCAL_MODEL_QUALITY_LEDGER_VERSION = 1;
export const LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT = 'shall-local-model-quality-ledger';
export const LOCAL_MODEL_QUALITY_LEDGER_REPORT_VERSION = 1;
export const LOCAL_MODEL_QUALITY_LEDGER_POLICY_VERSION = 1;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Closed task-class vocabulary; mirrors localModelConcurrencyPolicy. */
export const LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES = Object.freeze([
  'repo_summary',
  'docs_prep',
  'review_prep',
  'structured_extraction',
  'codegen',
  'tool_driving',
]);

/** Ordered quality/evidence tiers (low < standard < high). */
export const LOCAL_MODEL_QUALITY_LEDGER_TIERS = Object.freeze(['low', 'standard', 'high']);

const TIER_INDEX = Object.freeze({ low: 0, standard: 1, high: 2 });

/** Per-task-class risk tier. Evidence cannot be auto-upgraded across tiers. */
export const LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS = deepFreeze({
  repo_summary: 'low',
  docs_prep: 'low',
  review_prep: 'standard',
  structured_extraction: 'standard',
  codegen: 'high',
  tool_driving: 'high',
});

export const LOCAL_MODEL_QUALITY_LEDGER_STATUSES = Object.freeze([
  'qualified',
  'unqualified',
  'insufficient_data',
  'stale',
  'disputed',
]);

/** Explicit reason vocabulary for a task-class bucket. */
export const LOCAL_MODEL_QUALITY_LEDGER_REASON_CODES = Object.freeze({
  QUALIFIED: 'qualified',
  PASS_RATE_BELOW_THRESHOLD: 'pass_rate_below_threshold',
  INSUFFICIENT_SAMPLES: 'insufficient_samples',
  NO_OBSERVATIONS: 'no_observations',
  ALL_OBSERVATIONS_STALE: 'all_observations_stale',
  QUALIFICATION_TTL_EXCEEDED: 'qualification_ttl_exceeded',
  STRICT_EVIDENCE_REQUIRED: 'strict_evidence_required',
  EVIDENCE_TIER_BELOW_TASK_CLASS_RISK: 'evidence_tier_below_task_class_risk',
  CONFLICTING_HARNESS_VERSIONS: 'conflicting_harness_versions',
  CONFLICTING_DUPLICATE_OBSERVATION_ID: 'conflicting_duplicate_observation_id',
  RECORDED_AT_IN_FUTURE: 'recordedAt_in_future',
});

/**
 * Conservative default policy. Callers that need different thresholds pass
 * them explicitly; unknown policy keys are rejected rather than ignored.
 *   - 16 samples per task class at 90% pass rate;
 *   - observations count for up to 7 days, but a qualification expires 24 h
 *     after the newest counted observation;
 *   - only strict-oracle evidence counts.
 */
export const LOCAL_MODEL_QUALITY_LEDGER_POLICY = deepFreeze({
  policyVersion: LOCAL_MODEL_QUALITY_LEDGER_POLICY_VERSION,
  minSamples: 16,
  minPassRate: 0.9,
  maxAgeMs: 7 * DAY_MS,
  qualificationTtlMs: DAY_MS,
  requireStrict: true,
});

const POLICY_KEYS = Object.freeze([
  'policyVersion',
  'minSamples',
  'minPassRate',
  'maxAgeMs',
  'qualificationTtlMs',
  'requireStrict',
]);

/** How a caller may use qualifiedTaskClasses. Nothing is applied for them. */
export const LOCAL_MODEL_QUALITY_LEDGER_COMPOSITION = deepFreeze({
  consumerModule: 'localModelConcurrencyPolicy.planLocalModelConcurrency',
  consumerField: 'model.qualifiedTaskClasses',
  appliesAutomatically: false,
  callerMustPassExplicitly: true,
  scope: 'evidence_based_task_class_qualification_for_local_model_worker_slots',
});

export class LocalModelQualityLedgerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalModelQualityLedgerError';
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
function compareNullableStrings(a, b) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return compareStrings(a, b);
}
function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value) || Object.isFrozen(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}
function sortedUniqueStrings(list) {
  return [...new Set(list)].sort(compareStrings);
}

function invalidInput(message) {
  throw new LocalModelQualityLedgerError('invalid_input', message);
}
function invalidClock(message) {
  throw new LocalModelQualityLedgerError('invalid_clock', message);
}
function invalidPolicy(message) {
  throw new LocalModelQualityLedgerError('invalid_policy', message);
}

/**
 * Resolve explicit policy overrides onto the conservative default. Unknown
 * keys and out-of-range values throw LocalModelQualityLedgerError
 * ('invalid_policy'); telemetry/observation problems never throw. Returns a
 * deeply frozen policy object.
 */
export function resolveLocalModelQualityPolicy(overrides) {
  if (overrides === undefined || overrides === null) return LOCAL_MODEL_QUALITY_LEDGER_POLICY;
  if (!isRecord(overrides)) invalidPolicy('policy must be a plain object');
  const unknown = Object.keys(overrides).filter((key) => !POLICY_KEYS.includes(key));
  if (unknown.length > 0) invalidPolicy(`unknown policy key(s): ${unknown.sort(compareStrings).join(', ')}`);
  const merged = { ...LOCAL_MODEL_QUALITY_LEDGER_POLICY };
  for (const key of POLICY_KEYS) {
    if (overrides[key] !== undefined) merged[key] = overrides[key];
  }
  if (merged.policyVersion !== LOCAL_MODEL_QUALITY_LEDGER_POLICY_VERSION) {
    invalidPolicy(`policyVersion must be ${LOCAL_MODEL_QUALITY_LEDGER_POLICY_VERSION}`);
  }
  if (!isPositiveInteger(merged.minSamples) || merged.minSamples > 1_000_000_000) {
    invalidPolicy('minSamples must be an integer in 1..1000000000');
  }
  if (!isFiniteNumber(merged.minPassRate) || merged.minPassRate <= 0 || merged.minPassRate > 1) {
    invalidPolicy('minPassRate must be a finite number in (0,1]');
  }
  if (!isFiniteNumber(merged.maxAgeMs) || merged.maxAgeMs < 0) {
    invalidPolicy('maxAgeMs must be a finite number >= 0');
  }
  if (!isFiniteNumber(merged.qualificationTtlMs) || merged.qualificationTtlMs < 0) {
    invalidPolicy('qualificationTtlMs must be a finite number >= 0');
  }
  if (typeof merged.requireStrict !== 'boolean') {
    invalidPolicy('requireStrict must be a boolean');
  }
  return deepFreeze({ ...merged });
}

function readTargetModel(raw) {
  if (!isRecord(raw)) invalidInput('model must be a plain object with a non-empty id');
  if (typeof raw.id !== 'string' || raw.id.trim() === '') invalidInput('model.id must be a non-empty string');
  const id = raw.id.trim();
  let digest = null;
  for (const key of ['digest', 'version']) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      invalidInput(`model.${key} must be a non-empty string when provided`);
    }
    const trimmed = value.trim();
    if (digest !== null && digest !== trimmed) {
      invalidInput('model.digest and model.version disagree; supply one canonical digest');
    }
    digest = trimmed;
  }
  return { id, digest };
}

function displayString(value) {
  return typeof value === 'string' ? value : null;
}

function readObservation(raw) {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'observation_not_object', id: null, modelId: null, taskClass: null };
  }
  const idOrNull = raw.id === undefined || raw.id === null ? null : displayString(raw.id);
  const partial = {
    id: idOrNull,
    modelId: displayString(raw.modelId),
    taskClass: displayString(raw.taskClass),
  };
  const fail = (reason) => ({ ok: false, reason, ...partial });

  let id = null;
  if (raw.id !== undefined && raw.id !== null) {
    if (typeof raw.id !== 'string' || raw.id.trim() === '') return fail('id_invalid');
    id = raw.id.trim();
  }
  if (typeof raw.modelId !== 'string' || raw.modelId.trim() === '') return fail('modelId_missing_or_invalid');
  const modelId = raw.modelId.trim();

  let modelDigest = null;
  if (raw.modelDigest !== undefined && raw.modelDigest !== null) {
    if (typeof raw.modelDigest !== 'string' || raw.modelDigest.trim() === '') return fail('modelDigest_invalid');
    modelDigest = raw.modelDigest.trim();
  }

  if (typeof raw.taskClass !== 'string' || raw.taskClass.trim() === '') return fail('taskClass_missing_or_invalid');
  const taskClass = raw.taskClass.trim();
  if (!LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES.includes(taskClass)) return fail('unknown_task_class');

  let tier = null;
  if (raw.tier !== undefined && raw.tier !== null) {
    if (typeof raw.tier !== 'string' || !LOCAL_MODEL_QUALITY_LEDGER_TIERS.includes(raw.tier)) return fail('tier_invalid');
    tier = raw.tier;
  }

  if (!isNonNegativeInteger(raw.passed)) return fail('passed_invalid');
  if (!isPositiveInteger(raw.total) || raw.total > 1_000_000_000) return fail('total_invalid');
  if (raw.passed > raw.total) return fail('passed_exceeds_total');

  if (typeof raw.strict !== 'boolean') return fail('strict_missing_or_invalid');

  let harnessVersion = null;
  if (raw.harnessVersion !== undefined && raw.harnessVersion !== null) {
    if (typeof raw.harnessVersion !== 'string' || raw.harnessVersion.trim() === '') return fail('harnessVersion_invalid');
    harnessVersion = raw.harnessVersion.trim();
  }
  let baseline = null;
  if (raw.baseline !== undefined && raw.baseline !== null) {
    if (typeof raw.baseline !== 'string' || raw.baseline.trim() === '') return fail('baseline_invalid');
    baseline = raw.baseline.trim();
  }
  if (harnessVersion === null && baseline === null) return fail('harness_provenance_missing');

  if (!isFiniteNumber(raw.recordedAt)) return fail('recordedAt_invalid');

  const observation = {
    id,
    modelId,
    modelDigest,
    taskClass,
    tier,
    passed: raw.passed,
    total: raw.total,
    strict: raw.strict,
    harnessVersion,
    baseline,
    recordedAt: raw.recordedAt,
    source: typeof raw.source === 'string' ? raw.source : null,
    notes: typeof raw.notes === 'string' ? raw.notes : null,
  };
  return { ok: true, observation, fingerprint: JSON.stringify(observation) };
}

function identityKeyFor(modelId, modelDigest) {
  return JSON.stringify([modelId, modelDigest]);
}
function bucketKeyFor(modelId, modelDigest, taskClass) {
  return JSON.stringify([modelId, modelDigest, taskClass]);
}
function harnessKeyFor(observation) {
  return JSON.stringify([observation.harnessVersion, observation.baseline]);
}

function passRatePpmFor(passed, total) {
  if (total <= 0) return null;
  const ppm = (BigInt(passed) * 1_000_000n) / BigInt(total);
  return Number(ppm);
}
function meetsMinPassRate(passed, total, minPassRatePpm) {
  if (total <= 0) return null;
  return BigInt(passed) * 1_000_000n >= BigInt(total) * BigInt(minPassRatePpm);
}

function emptyBucket(taskClass, riskTier, policy, minPassRatePpm) {
  return {
    taskClass,
    riskTier,
    status: 'insufficient_data',
    qualified: false,
    reasonCodes: ['no_observations'],
    passed: 0,
    total: 0,
    passRate: null,
    passRatePpm: null,
    minPassRatePpm,
    meetsMinPassRate: null,
    minSamples: policy.minSamples,
    requiredSamplesMet: false,
    observationCount: 0,
    staleObservationCount: 0,
    nonStrictExcludedCount: 0,
    tierIneligibleObservationCount: 0,
    oldestRecordedAt: null,
    newestRecordedAt: null,
    oldestCountedRecordedAt: null,
    newestCountedRecordedAt: null,
    harnessVersions: [],
    baselines: [],
    countedObservationIds: [],
    conflictingDuplicateIds: [],
  };
}

function evaluateTaskClass(taskClass, matched, conflictIds, now, policy, minPassRatePpm) {
  const riskTier = LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass];
  const bucket = emptyBucket(taskClass, riskTier, policy, minPassRatePpm);
  const reasons = [];

  if (matched.length > 0) {
    bucket.oldestRecordedAt = Math.min(...matched.map((o) => o.recordedAt));
    bucket.newestRecordedAt = Math.max(...matched.map((o) => o.recordedAt));
  }

  // Freshness: age > maxAgeMs, or recordedAt later than the injected clock.
  const fresh = [];
  let futureCount = 0;
  for (const observation of matched) {
    if (observation.recordedAt > now) {
      futureCount += 1;
      continue;
    }
    if (now - observation.recordedAt > policy.maxAgeMs) continue;
    fresh.push(observation);
  }
  bucket.staleObservationCount = matched.length - fresh.length;

  // Evidence tier must reach the task class's inherent risk tier.
  const tierIndexFor = (observation) => TIER_INDEX[observation.tier ?? riskTier];
  const tierEligible = fresh.filter((observation) => tierIndexFor(observation) >= TIER_INDEX[riskTier]);
  bucket.tierIneligibleObservationCount = fresh.length - tierEligible.length;

  // Strict-only by default; requireStrict:false is an explicit opt-in.
  let admissible = tierEligible;
  if (policy.requireStrict) {
    admissible = tierEligible.filter((observation) => observation.strict === true);
    bucket.nonStrictExcludedCount = tierEligible.length - admissible.length;
  }

  let passed = 0;
  let total = 0;
  for (const observation of admissible) {
    passed += observation.passed;
    total += observation.total;
  }
  bucket.passed = passed;
  bucket.total = total;
  bucket.observationCount = admissible.length;
  bucket.passRatePpm = passRatePpmFor(passed, total);
  bucket.passRate = bucket.passRatePpm === null ? null : bucket.passRatePpm / 1_000_000;
  bucket.meetsMinPassRate = meetsMinPassRate(passed, total, minPassRatePpm);
  bucket.requiredSamplesMet = total >= policy.minSamples;
  bucket.harnessVersions = sortedUniqueStrings(
    admissible.map((o) => o.harnessVersion).filter((value) => value !== null),
  );
  bucket.baselines = sortedUniqueStrings(
    admissible.map((o) => o.baseline).filter((value) => value !== null),
  );
  bucket.countedObservationIds = sortedUniqueStrings(
    admissible.map((o) => o.id).filter((value) => value !== null),
  );
  bucket.conflictingDuplicateIds = [...conflictIds].sort(compareStrings);
  if (admissible.length > 0) {
    bucket.oldestCountedRecordedAt = Math.min(...admissible.map((o) => o.recordedAt));
    bucket.newestCountedRecordedAt = Math.max(...admissible.map((o) => o.recordedAt));
  }

  const harnessKeys = sortedUniqueStrings(admissible.map(harnessKeyFor));

  if (conflictIds.size > 0) {
    bucket.status = 'disputed';
    reasons.push('conflicting_duplicate_observation_id');
  } else if (matched.length === 0) {
    bucket.status = 'insufficient_data';
    reasons.push('no_observations');
  } else if (fresh.length === 0) {
    bucket.status = 'stale';
    reasons.push('all_observations_stale');
    if (futureCount > 0) reasons.push('recordedAt_in_future');
  } else if (admissible.length === 0) {
    bucket.status = 'insufficient_data';
    if (tierEligible.length === 0) reasons.push('evidence_tier_below_task_class_risk');
    else reasons.push('strict_evidence_required');
  } else if (harnessKeys.length > 1) {
    bucket.status = 'disputed';
    reasons.push('conflicting_harness_versions');
  } else if (now - bucket.newestCountedRecordedAt > policy.qualificationTtlMs) {
    bucket.status = 'stale';
    reasons.push('qualification_ttl_exceeded');
  } else if (total < policy.minSamples) {
    bucket.status = 'insufficient_data';
    reasons.push('insufficient_samples');
  } else if (bucket.meetsMinPassRate === true) {
    bucket.status = 'qualified';
    bucket.qualified = true;
    reasons.push('qualified');
  } else {
    bucket.status = 'unqualified';
    reasons.push('pass_rate_below_threshold');
  }

  bucket.reasonCodes = reasons;
  return bucket;
}

function summarizeStatuses(classes) {
  const byStatus = {
    qualified: [],
    unqualified: [],
    insufficient_data: [],
    stale: [],
    disputed: [],
  };
  for (const bucket of classes) byStatus[bucket.status].push(bucket.taskClass);
  return byStatus;
}

function compareIdentityRows(a, b) {
  const byId = compareStrings(a.modelId, b.modelId);
  if (byId !== 0) return byId;
  return compareNullableStrings(a.modelDigest, b.modelDigest);
}

function sortExcluded(rows) {
  return [...rows].sort((a, b) => (
    compareNullableStrings(a.reason, b.reason) ||
    compareNullableStrings(a.modelId, b.modelId) ||
    compareNullableStrings(a.taskClass, b.taskClass) ||
    compareNullableStrings(a.id, b.id)
  ));
}

/**
 * Evaluate the ledger. See the module header for semantics. The report is a
 * deeply frozen, JSON-serialisable, deterministic value; inputs are untouched.
 */
export function evaluateLocalModelQuality(input = {}) {
  if (!isRecord(input)) invalidInput('evaluateLocalModelQuality expects an object');
  const now = input.now;
  if (!isFiniteNumber(now)) invalidClock('now must be a finite epoch-millisecond number (injected clock)');
  const policy = resolveLocalModelQualityPolicy(input.policy);
  const target = readTargetModel(input.model);
  const rawObservations = input.observations === undefined ? [] : input.observations;
  if (!Array.isArray(rawObservations)) invalidInput('observations must be an array when provided');

  const excludedObservations = [];
  const validObservations = [];
  for (const raw of rawObservations) {
    const parsed = readObservation(raw);
    if (!parsed.ok) {
      excludedObservations.push({
        reason: parsed.reason,
        id: parsed.id,
        modelId: parsed.modelId,
        taskClass: parsed.taskClass,
      });
      continue;
    }
    validObservations.push(parsed.observation);
  }

  // Duplicate-id handling: identical copies count once; conflicting copies are
  // rejected in full and mark the affected buckets as disputed.
  const groupsById = new Map();
  const withoutId = [];
  for (const observation of validObservations) {
    if (observation.id === null) {
      withoutId.push(observation);
      continue;
    }
    const group = groupsById.get(observation.id);
    if (group === undefined) groupsById.set(observation.id, [observation]);
    else group.push(observation);
  }
  const deduped = [...withoutId];
  let duplicatesDeduped = 0;
  let duplicateIdConflicts = 0;
  const conflictIdsByBucket = new Map();
  for (const [id, group] of groupsById) {
    const distinct = new Map();
    for (const observation of group) distinct.set(JSON.stringify(observation), observation);
    if (distinct.size === 1) {
      deduped.push(group[0]);
      duplicatesDeduped += group.length - 1;
      continue;
    }
    duplicateIdConflicts += 1;
    for (const observation of group) {
      excludedObservations.push({
        reason: 'conflicting_duplicate_observation_id',
        id,
        modelId: observation.modelId,
        taskClass: observation.taskClass,
      });
      const bucketKey = bucketKeyFor(observation.modelId, observation.modelDigest, observation.taskClass);
      const ids = conflictIdsByBucket.get(bucketKey);
      if (ids === undefined) conflictIdsByBucket.set(bucketKey, new Set([id]));
      else ids.add(id);
    }
  }

  // Identities come only from valid, deduped evidence, plus the selected model.
  const identityMap = new Map();
  for (const observation of deduped) {
    const key = identityKeyFor(observation.modelId, observation.modelDigest);
    if (!identityMap.has(key)) {
      identityMap.set(key, { modelId: observation.modelId, modelDigest: observation.modelDigest });
    }
  }
  const selectedKey = identityKeyFor(target.id, target.digest);
  if (!identityMap.has(selectedKey)) identityMap.set(selectedKey, { modelId: target.id, modelDigest: target.digest });

  const minPassRatePpm = Math.round(policy.minPassRate * 1_000_000);

  const identityRows = [...identityMap.values()]
    .map((identity) => {
      const classes = LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES.map((taskClass) => {
        const matched = deduped.filter((observation) => (
          observation.modelId === identity.modelId &&
          observation.modelDigest === identity.modelDigest &&
          observation.taskClass === taskClass
        ));
        const key = bucketKeyFor(identity.modelId, identity.modelDigest, taskClass);
        const conflictIds = conflictIdsByBucket.get(key) ?? new Set();
        return evaluateTaskClass(taskClass, matched, conflictIds, now, policy, minPassRatePpm);
      });
      return {
        modelId: identity.modelId,
        modelDigest: identity.modelDigest,
        selected: identityKeyFor(identity.modelId, identity.modelDigest) === selectedKey,
        qualifiedTaskClasses: classes.filter((bucket) => bucket.qualified).map((bucket) => bucket.taskClass),
        classes,
      };
    })
    .sort(compareIdentityRows);

  const selectedRow = identityRows.find((row) => row.selected);
  const classes = selectedRow.classes;
  const qualifiedTaskClasses = [...selectedRow.qualifiedTaskClasses];
  const byStatus = summarizeStatuses(classes);

  let summaryPassed = 0;
  let summaryTotal = 0;
  let summaryObservations = 0;
  for (const bucket of classes) {
    summaryPassed += bucket.passed;
    summaryTotal += bucket.total;
    summaryObservations += bucket.observationCount;
  }
  const summaryPassRatePpm = passRatePpmFor(summaryPassed, summaryTotal);

  const excludedByReason = {};
  for (const row of excludedObservations) {
    excludedByReason[row.reason] = (excludedByReason[row.reason] ?? 0) + 1;
  }
  const excludedByReasonSorted = {};
  for (const key of Object.keys(excludedByReason).sort(compareStrings)) excludedByReasonSorted[key] = excludedByReason[key];

  const report = {
    format: LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT,
    version: LOCAL_MODEL_QUALITY_LEDGER_REPORT_VERSION,
    now,
    model: { id: target.id, digest: target.digest },
    advisoryOnly: true,
    sideEffects: false,
    performsModelCalls: false,
    readsClock: false,
    mutatesInputs: false,
    policy,
    qualifiedTaskClasses,
    qualifiedQualityTiers: LOCAL_MODEL_QUALITY_LEDGER_TIERS.filter((tier) => (
      classes.some((bucket) => bucket.qualified && bucket.riskTier === tier)
    )),
    classes,
    ledger: identityRows,
    byStatus,
    summary: {
      taskClassesEvaluated: classes.length,
      qualified: byStatus.qualified.length,
      unqualified: byStatus.unqualified.length,
      insufficient_data: byStatus.insufficient_data.length,
      stale: byStatus.stale.length,
      disputed: byStatus.disputed.length,
      observationCount: summaryObservations,
      passed: summaryPassed,
      total: summaryTotal,
      passRatePpm: summaryPassRatePpm,
      passRate: summaryPassRatePpm === null ? null : summaryPassRatePpm / 1_000_000,
    },
    counts: {
      observationsProvided: rawObservations.length,
      observationsAccepted: deduped.length,
      observationsExcluded: excludedObservations.length,
      duplicatesDeduped,
      duplicateIdConflicts,
      identities: identityRows.length,
      excludedByReason: excludedByReasonSorted,
    },
    excludedObservations: sortExcluded(excludedObservations),
    composition: LOCAL_MODEL_QUALITY_LEDGER_COMPOSITION,
  };
  return deepFreeze(report);
}

// ---------------------------------------------------------------------------
// w818 Device B evidence fixture (reports/evidence/device-b-local-ai-r235)
// ---------------------------------------------------------------------------
// Read from run-summary.json at generatedAt 2026-12-26T00:53:29.424Z:
//   run.worker         w818-device-b-local-ai
//   run.config.model   qwen2.5:0.5b
//   api.modelDigest    6467b5fd...2216fc
//   quality.*          runs 4, strictPass 0 for each of T1..T4 → 0/16 strict.
// These constants are inputs to an evaluation, not a live measurement and not
// an automatic qualification. T1=repo_summary, T2=structured_extraction,
// T3=review_prep, T4=codegen.
export const DEVICE_B_W818_STRICT_QUALITY_EVIDENCE = deepFreeze({
  source: 'reports/evidence/device-b-local-ai-r235/run-summary.json',
  task: 'DEVICE-B-LOCAL-AI-CONCURRENCY',
  worker: 'w818-device-b-local-ai',
  modelId: 'qwen2.5:0.5b',
  modelDigest: '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc',
  harnessVersion: 'w818-strict-oracle-v1',
  baseline: 'device-b-local-ai-r235',
  recordedAt: 1798246409424,
  strictPasses: 0,
  strictTotal: 16,
  runsPerTaskClass: 4,
  taskClassRuns: deepFreeze({
    repo_summary: 4,
    structured_extraction: 4,
    review_prep: 4,
    codegen: 4,
  }),
  verdict: 'PARTIAL_NOT_QUALIFIED_FOR_STRICT_ORACLE',
});

export const DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS = deepFreeze([
  {
    id: 'w818-T1-repo_summary',
    modelId: 'qwen2.5:0.5b',
    modelDigest: '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc',
    taskClass: 'repo_summary',
    passed: 0,
    total: 4,
    strict: true,
    harnessVersion: 'w818-strict-oracle-v1',
    baseline: 'device-b-local-ai-r235',
    recordedAt: 1798246409424,
    source: 'reports/evidence/device-b-local-ai-r235/run-summary.json#quality.T1_repo_summary_json',
    notes: 'w818 strict oracle: 0/4 strict passes across four runs.',
  },
  {
    id: 'w818-T2-structured_extraction',
    modelId: 'qwen2.5:0.5b',
    modelDigest: '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc',
    taskClass: 'structured_extraction',
    passed: 0,
    total: 4,
    strict: true,
    harnessVersion: 'w818-strict-oracle-v1',
    baseline: 'device-b-local-ai-r235',
    recordedAt: 1798246409424,
    source: 'reports/evidence/device-b-local-ai-r235/run-summary.json#quality.T2_structured_extraction_pkg',
    notes: 'w818 strict oracle: 0/4 strict passes across four runs.',
  },
  {
    id: 'w818-T3-review_prep',
    modelId: 'qwen2.5:0.5b',
    modelDigest: '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc',
    taskClass: 'review_prep',
    passed: 0,
    total: 4,
    strict: true,
    harnessVersion: 'w818-strict-oracle-v1',
    baseline: 'device-b-local-ai-r235',
    recordedAt: 1798246409424,
    source: 'reports/evidence/device-b-local-ai-r235/run-summary.json#quality.T3_review_prep_backup_script',
    notes: 'w818 strict oracle: 0/4 strict passes across four runs.',
  },
  {
    id: 'w818-T4-codegen',
    modelId: 'qwen2.5:0.5b',
    modelDigest: '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc',
    taskClass: 'codegen',
    passed: 0,
    total: 4,
    strict: true,
    harnessVersion: 'w818-strict-oracle-v1',
    baseline: 'device-b-local-ai-r235',
    recordedAt: 1798246409424,
    source: 'reports/evidence/device-b-local-ai-r235/run-summary.json#quality.T4_codegen_normalize_language',
    notes: 'w818 strict oracle: 0/4 strict passes across four runs.',
  },
]);

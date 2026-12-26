// W889 G2 — persisted trusted local-AI qualification evidence + observation
// pipeline behind the W876 G1 gate.
//
// What this module owns
// ---------------------
//   1. A bounded, server-data-dir observation store
//      (<dataDir>/local-ai/qualification-ledger.v1.json): strict model
//      metadata + strict observation records (epoch-ms timestamps, exact model
//      id+digest, closed task-class/tier vocabulary, provenance, source).
//      Writes are validated, size/count bounded, 0600 regular files written via
//      a same-directory temp file + fsync + rename, confined to the real
//      <dataDir>/local-ai directory, no symlink following and owner-only.
//   2. Evaluation through the existing pure W873/W855 quality ledger
//      (evaluateLocalModelQuality). No thresholds or task-class isolation are
//      reimplemented here; the ledger default policy (16 samples, >= 0.90
//      pass rate, 7-day observation max age, 24h qualification TTL, strict
//      evidence only) is used.
//   3. Evidence envelope construction + canonical loading/validation using the
//      W876 canonical validator (normalizeLocalAIQualityEvidence). A canonical
//      evidence file is trusted only when it is a 0600 regular file at
//      <dataDir>/local-ai/quality-evidence.v1.json (or an explicit server-owned
//      VANTHOR_LOCAL_AI_QUALITY_EVIDENCE absolute path), issuer is
//      `owner-local-qualification`, recordedAt is present and fresh, tiers are
//      exactly the ledger risk tiers for the qualified task classes, and — when
//      the observation ledger exists — the envelope still matches a fresh
//      ledger evaluation at the injected clock (classes/tiers/metadata/TTL).
//      Absent/invalid/untrusted/stale evidence qualifies nothing: the gate
//      fails closed with model_qualification_unknown.
//   4. Owner-only read-only status projection + GET route
//      `/api/v1/v7/local-ai/quality` (never mutates, never accepts request
//      paths or thresholds; owner check mirrors storageAdmissionApi).
//   5. A raw-adapter for the existing w870 r249 run JSON. It maps each executed
//      task to ONE strict pass/fail sample (total=1), never to its sub-check
//      count; a single w870 run can therefore never reach 16 samples in a task
//      class and auto-qualify.
//
// No network, no model call, no Kiorly access, no credentials, no timers.
// Observation ingestion/evidence writing is performed only by the explicit
// server-side CLI/helper calls (scripts/local/build-local-ai-quality-evidence.mjs
// is dry-run by default, --write is explicit). The app loads evidence once at
// init; there is no HTTP mutation/reload endpoint.

import fs from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import {
  LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES,
  LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
  LOCAL_AI_QUALITY_TIERS,
  LOCAL_AI_TASK_CLASSES,
  loadLocalAIQualityEvidence,
  normalizeLocalAIQualityEvidence,
} from './localAIAppInjection.js';
import {
  LOCAL_MODEL_QUALITY_LEDGER_POLICY,
  LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES,
  LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS,
  evaluateLocalModelQuality,
} from '../../../packages/shall-product/src/localModelQualityLedger.js';

export const LOCAL_AI_QUALIFICATION_ISSUER = 'owner-local-qualification';
export const LOCAL_AI_QUALIFICATION_DIR = 'local-ai';
export const LOCAL_AI_QUALITY_EVIDENCE_FILENAME = 'quality-evidence.v1.json';
export const LOCAL_AI_QUALIFICATION_LEDGER_FILENAME = 'qualification-ledger.v1.json';
export const LOCAL_AI_QUALIFICATION_LEDGER_SCHEMA = 'shall.localAIQualificationLedger.v1';
export const LOCAL_AI_QUALIFICATION_INPUT_SCHEMA = 'shall.localAIQualificationInput.v1';
export const LOCAL_AI_QUALIFICATION_STATUS_SCHEMA = 'shall.localAIQualificationStatus.v1';
export const LOCAL_AI_QUALIFICATION_STATUS_PATH = '/api/v1/v7/local-ai/quality';
export const LOCAL_AI_QUALIFICATION_ENV_VAR = 'VANTHOR_LOCAL_AI_QUALITY_EVIDENCE';
export const LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES = 1024 * 1024;
export const LOCAL_AI_QUALIFICATION_MAX_OBSERVATIONS = 2048;
export const LOCAL_AI_QUALIFICATION_MAX_MODELS = 64;
export const LOCAL_AI_QUALIFICATION_MAX_INPUT_BYTES = 4 * 1024 * 1024;
export const LOCAL_AI_QUALIFICATION_EVIDENCE_DISPLAY_PATH = `${LOCAL_AI_QUALIFICATION_DIR}/${LOCAL_AI_QUALITY_EVIDENCE_FILENAME}`;
export const LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH = `${LOCAL_AI_QUALIFICATION_DIR}/${LOCAL_AI_QUALIFICATION_LEDGER_FILENAME}`;
export const LOCAL_AI_QUALIFICATION_POLICY = LOCAL_MODEL_QUALITY_LEDGER_POLICY;

const DIGEST_RE = /^(?:sha256:)?[0-9a-f]{64}$/;
const OBSERVATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/#-]{0,159}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const CLOCK_SKEW_MS = 60 * 1000;
const LOCK_STALE_MS = 30 * 1000;
const LOCK_TIMEOUT_MS = 3000;
const TASK_CLASS_SET = new Set(LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES);
const TIER_SET = new Set(LOCAL_AI_QUALITY_TIERS);
const DIGEST_PREFIX_LENGTH = 12;

export class LocalAIQualificationStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalAIQualificationStoreError';
    this.code = code;
  }
}

function storeError(code, message) {
  return new LocalAIQualificationStoreError(`local_ai_quality/${code}`, message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}
function isPositiveSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function isNonNegativeSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function digestPrefix(digest) {
  if (typeof digest !== 'string') return null;
  return digest.replace(/^sha256:/, '').slice(0, DIGEST_PREFIX_LENGTH);
}
function isoFromMs(ms) {
  return new Date(ms).toISOString();
}
function runtimeUid() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}
function boundedText(value, { field, max, index, required = false, pattern = null }) {
  if (value === undefined || value === null) {
    if (required) throw storeError('invalid_observation', `observation[${index}].${field} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw storeError('invalid_observation', `observation[${index}].${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > max || CONTROL_CHARS_RE.test(trimmed)) {
    throw storeError('invalid_observation', `observation[${index}].${field} must be a non-empty printable string <= ${max} chars`);
  }
  if (pattern !== null && !pattern.test(trimmed)) {
    throw storeError('invalid_observation', `observation[${index}].${field} has an invalid format`);
  }
  return trimmed;
}

/**
 * Parse an ISO-8601 timestamp or epoch-ms integer (strict). Returns epoch ms or
 * null. Seconds-level fractional digits are accepted to nanosecond precision by
 * the ISO pattern; Date.parse truncates to ms.
 */
export function parseLocalAIQualificationTimestamp(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!ISO_TIMESTAMP_RE.test(text)) return null;
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  return null;
}

// ---------------------------------------------------------------------------
// Strict model metadata + observation normalization (pure)
// ---------------------------------------------------------------------------

const MODEL_KEYS = new Set(['id', 'digest', 'weightsBytes', 'contextTokensPerSlot', 'measuredParallelism']);
const OBSERVATION_KEYS = new Set([
  'id', 'modelId', 'modelDigest', 'taskClass', 'tier', 'passed', 'total', 'strict',
  'harnessVersion', 'baseline', 'recordedAt', 'source', 'reference', 'notes',
]);

/**
 * Strictly validate one model metadata descriptor. Reuses the canonical W876
 * model validation (by constructing a placeholder single-model envelope); the
 * returned descriptor is the normalized W876 `model` descriptor.
 */
export function normalizeLocalAIQualificationModel(raw, index = 0) {
  if (!isRecord(raw)) throw storeError('invalid_model', `models[${index}] must be an object`);
  for (const key of Object.keys(raw)) {
    if (!MODEL_KEYS.has(key)) throw storeError('invalid_model', `models[${index}] has unknown field ${key}`);
  }
  try {
    const normalized = normalizeLocalAIQualityEvidence({
      schema: LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
      trusted: true,
      issuer: LOCAL_AI_QUALIFICATION_ISSUER,
      models: [{
        ...raw,
        qualifiedTaskClasses: ['repo_summary'],
        qualifiedQualityTiers: ['low'],
      }],
    });
    const entry = normalized.values().next().value;
    return entry.model;
  } catch (error) {
    throw storeError('invalid_model', `models[${index}]: ${String(error?.message ?? error).slice(0, 300)}`);
  }
}

/**
 * Strictly validate one measured observation and normalize its recordedAt to
 * epoch ms. Reuses the ledger's closed task-class/tier vocabulary; requires an
 * explicit id, exact model id+digest, strict counts (passed/total samples),
 * strict boolean, harnessVersion and/or baseline provenance, and a source
 * reference.
 */
export function normalizeLocalAIQualificationObservation(raw, index = 0) {
  if (!isRecord(raw)) throw storeError('invalid_observation', `observation[${index}] must be an object`);
  for (const key of Object.keys(raw)) {
    if (!OBSERVATION_KEYS.has(key)) throw storeError('invalid_observation', `observation[${index}] has unknown field ${key}`);
  }
  const id = boundedText(raw.id, { field: 'id', max: 160, index, required: true, pattern: OBSERVATION_ID_RE });
  const modelId = boundedText(raw.modelId, { field: 'modelId', max: 200, index, required: true });
  const modelDigest = boundedText(raw.modelDigest, { field: 'modelDigest', max: 80, index, required: true });
  if (!DIGEST_RE.test(modelDigest)) throw storeError('invalid_observation', `observation[${index}].modelDigest must be a 64-hex sha256 digest (optionally prefixed sha256:)`);
  if (typeof raw.taskClass !== 'string' || !TASK_CLASS_SET.has(raw.taskClass)) {
    throw storeError('invalid_observation', `observation[${index}].taskClass must be one of ${[...TASK_CLASS_SET].join(', ')}`);
  }
  let tier;
  if (raw.tier !== undefined && raw.tier !== null) {
    if (typeof raw.tier !== 'string' || !TIER_SET.has(raw.tier)) {
      throw storeError('invalid_observation', `observation[${index}].tier must be one of ${LOCAL_AI_QUALITY_TIERS.join(', ')}`);
    }
    tier = raw.tier;
  }
  if (!isNonNegativeSafeInteger(raw.passed)) throw storeError('invalid_observation', `observation[${index}].passed must be a non-negative safe integer`);
  if (!isPositiveSafeInteger(raw.total) || raw.total > 1_000_000_000) throw storeError('invalid_observation', `observation[${index}].total must be an integer in 1..1000000000`);
  if (raw.passed > raw.total) throw storeError('invalid_observation', `observation[${index}].passed must not exceed total`);
  if (typeof raw.strict !== 'boolean') throw storeError('invalid_observation', `observation[${index}].strict must be a boolean`);
  const harnessVersion = boundedText(raw.harnessVersion, { field: 'harnessVersion', max: 120, index });
  const baseline = boundedText(raw.baseline, { field: 'baseline', max: 120, index });
  if (harnessVersion === undefined && baseline === undefined) {
    throw storeError('invalid_observation', `observation[${index}] requires harnessVersion or baseline provenance`);
  }
  const recordedAt = parseLocalAIQualificationTimestamp(raw.recordedAt);
  if (recordedAt === null) throw storeError('invalid_observation', `observation[${index}].recordedAt must be an ISO timestamp or positive epoch-ms integer`);
  const sourceValue = isNonEmptyString(raw.source) ? raw.source : raw.reference;
  const source = boundedText(sourceValue, { field: 'source', max: 400, index, required: true });
  const notes = boundedText(raw.notes, { field: 'notes', max: 1000, index });
  return {
    id,
    modelId,
    modelDigest,
    taskClass: raw.taskClass,
    ...(tier !== undefined ? { tier } : {}),
    passed: raw.passed,
    total: raw.total,
    strict: raw.strict,
    ...(harnessVersion !== undefined ? { harnessVersion } : {}),
    ...(baseline !== undefined ? { baseline } : {}),
    recordedAt,
    source,
    ...(notes !== undefined ? { notes } : {}),
  };
}

function normalizeModelList(raw, label = 'models') {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw storeError('invalid_input', `${label} must be an array when provided`);
  if (raw.length > LOCAL_AI_QUALIFICATION_MAX_MODELS) throw storeError('limit', `${label} exceeds ${LOCAL_AI_QUALIFICATION_MAX_MODELS} entries`);
  const models = raw.map((entry, index) => normalizeLocalAIQualificationModel(entry, index));
  const seen = new Set();
  for (const model of models) {
    if (seen.has(model.id)) throw storeError('conflict', `${label} contains duplicate model id ${model.id}`);
    seen.add(model.id);
  }
  return models;
}

function normalizeObservationList(raw, label = 'observations') {
  if (!Array.isArray(raw)) throw storeError('invalid_input', `${label} must be an array`);
  if (raw.length > LOCAL_AI_QUALIFICATION_MAX_OBSERVATIONS) throw storeError('limit', `${label} exceeds ${LOCAL_AI_QUALIFICATION_MAX_OBSERVATIONS} entries`);
  return raw.map((entry, index) => normalizeLocalAIQualificationObservation(entry, index));
}

// ---------------------------------------------------------------------------
// w870 r249 raw-run adapter: ONE executed task => ONE strict sample (1 total)
// ---------------------------------------------------------------------------

export const LOCAL_AI_R249_RUN_SCHEMA = 'shall.local-model-qualification-r249.v1';
export const LOCAL_AI_R249_TASK_TYPE_TO_CLASS = Object.freeze({
  repo_understanding: 'repo_summary',
  documentation: 'docs_prep',
  context_compression: 'docs_prep',
  independent_review: 'review_prep',
  structured_json: 'structured_extraction',
  arabic_mixed_extraction: 'structured_extraction',
  code_generation: 'codegen',
  refactoring: 'codegen',
  debugging: 'codegen',
  test_generation: 'codegen',
  tool_calling: 'tool_driving',
});

/**
 * Convert a w870 r249 raw run JSON into strict observations without invoking
 * any model. Each executed task is one sample: passed=1 only when the task
 * verdict is exactly `pass`, total=1. Sub-check scores are NOT sample counts
 * (this is what keeps a single 11-task run from auto-reaching 16 samples).
 * Exact weightsBytes metadata is not present in the r249 run JSON, so the
 * conversion returns `models: []`; callers must supply model metadata in a
 * normalized bundle before evidence can be written.
 */
export function convertR249RunToObservations(raw) {
  if (!isRecord(raw) || raw.schema !== LOCAL_AI_R249_RUN_SCHEMA) {
    throw storeError('invalid_input', `r249 run schema must be ${LOCAL_AI_R249_RUN_SCHEMA}`);
  }
  const modelId = boundedText(raw.model, { field: 'model', max: 200, index: 0, required: true });
  const digest = boundedText(raw.profile?.digest, { field: 'profile.digest', max: 80, index: 0, required: true });
  if (!DIGEST_RE.test(digest)) throw storeError('invalid_input', 'r249 profile.digest must be a 64-hex sha256 digest');
  if (!Array.isArray(raw.tasks)) throw storeError('invalid_input', 'r249 tasks must be an array');
  const runEndedMs = parseLocalAIQualificationTimestamp(raw.runWindow?.endedAt);
  if (runEndedMs === null) throw storeError('invalid_input', 'r249 runWindow.endedAt must be an ISO timestamp');
  const harnessName = isNonEmptyString(raw.harness?.name) ? raw.harness.name.trim().slice(0, 60) : 'qualify-local-models-r249';
  const harnessVersion = isNonEmptyString(raw.harness?.version) ? raw.harness.version.trim().slice(0, 24) : 'unknown';
  const ctx = isPositiveSafeInteger(raw.settings?.num_ctx) ? raw.settings.num_ctx : null;
  const think = isNonEmptyString(raw.settings?.think) ? raw.settings.think.trim().slice(0, 16) : 'default';
  const provenance = `${harnessName}@${harnessVersion}:think=${think}${ctx !== null ? `:ctx=${ctx}` : ''}`.slice(0, 120);
  const baseline = 'local-model-qualification-r249';
  const modelHash = createHash('sha256').update(modelId).digest('hex').slice(0, 12);
  const observations = [];
  raw.tasks.forEach((task, index) => {
    if (!isRecord(task)) throw storeError('invalid_input', `r249 tasks[${index}] must be an object`);
    if (task.executed !== true) return;
    const taskType = typeof task.type === 'string' ? task.type.trim() : '';
    const taskClass = LOCAL_AI_R249_TASK_TYPE_TO_CLASS[taskType];
    if (!taskClass) throw storeError('invalid_input', `r249 tasks[${index}] has unsupported type ${JSON.stringify(task.type)}`);
    const taskEndedMs = parseLocalAIQualificationTimestamp(task.endedAt);
    const recordedAt = taskEndedMs !== null && taskEndedMs <= runEndedMs + CLOCK_SKEW_MS ? taskEndedMs : runEndedMs;
    const verdict = typeof task.verdict === 'string' ? task.verdict : 'unknown';
    const passed = verdict === 'pass' ? 1 : 0;
    observations.push({
      id: `r249-${modelHash}-${runEndedMs}-${taskType}`.slice(0, 160),
      modelId,
      modelDigest: digest,
      taskClass,
      passed,
      total: 1,
      strict: true,
      harnessVersion: provenance,
      baseline,
      recordedAt,
      source: `r249-run:${modelId}:${raw.runWindow.endedAt}:task=${taskType}`,
      notes: `w870/r249 single executed task sample; verdict=${verdict}; passed=1 only for verdict=pass; sub-check counts are not used as samples.`,
    });
  });
  return { format: 'r249-run', models: [], observations };
}

/**
 * Auto-detect and normalize a CLI input document:
 *   - normalized bundle: { schema: shall.localAIQualificationInput.v1, models?, observations }
 *   - plain array of observations
 *   - w870 r249 raw run JSON (converted to one-sample-per-task observations)
 */
export function parseLocalAIQualificationInput(raw) {
  if (Array.isArray(raw)) return { format: 'observation-array', models: [], observations: normalizeObservationList(raw) };
  if (!isRecord(raw)) throw storeError('invalid_input', 'qualification input must be a JSON object or array');
  if (raw.schema === LOCAL_AI_R249_RUN_SCHEMA) {
    const converted = convertR249RunToObservations(raw);
    return { format: converted.format, models: converted.models, observations: normalizeObservationList(converted.observations) };
  }
  if (raw.schema !== LOCAL_AI_QUALIFICATION_INPUT_SCHEMA) {
    throw storeError('invalid_input', `schema must be ${LOCAL_AI_QUALIFICATION_INPUT_SCHEMA} or ${LOCAL_AI_R249_RUN_SCHEMA}`);
  }
  for (const key of Object.keys(raw)) {
    if (!['schema', 'models', 'observations'].includes(key)) throw storeError('invalid_input', `unknown input field ${key}`);
  }
  const models = normalizeModelList(raw.models, 'models');
  if (!Array.isArray(raw.observations)) throw storeError('invalid_input', 'observations must be an array');
  const observations = normalizeObservationList(raw.observations);
  validateObservationDigestsAgainstModels(models, observations);
  return { format: 'normalized', models, observations };
}

function validateObservationDigestsAgainstModels(models, observations) {
  const byId = new Map(models.map((model) => [model.id, model]));
  observations.forEach((observation, index) => {
    const metadata = byId.get(observation.modelId);
    if (metadata && metadata.digest !== observation.modelDigest) {
      throw storeError('invalid_observation', `observation[${index}] modelDigest does not match the model metadata digest for ${observation.modelId}`);
    }
  });
}

// ---------------------------------------------------------------------------
// Pure merge + evaluation through the existing ledger
// ---------------------------------------------------------------------------

function observationFingerprint(observation) {
  return JSON.stringify(observation);
}
function modelFingerprint(model) {
  return JSON.stringify(model);
}

/**
 * Merge incoming normalized models/observations into existing normalized
 * data. Identical model metadata and identical observation ids are idempotent;
 * conflicting metadata, conflicting duplicate observation ids, digest mismatch
 * or count overflow throw fail-closed errors.
 */
export function mergeLocalAIQualificationData(existing = {}, incoming = {}) {
  const existingModels = normalizeModelList(existing.models ?? [], 'existing.models');
  const existingObservations = normalizeObservationList(existing.observations ?? [], 'existing.observations');
  const incomingModels = normalizeModelList(incoming.models ?? [], 'models');
  const incomingObservations = normalizeObservationList(incoming.observations ?? [], 'observations');
  const modelMap = new Map(existingModels.map((model) => [model.id, model]));
  for (const model of incomingModels) {
    const prior = modelMap.get(model.id);
    if (prior === undefined) {
      modelMap.set(model.id, model);
    } else if (modelFingerprint(prior) !== modelFingerprint(model)) {
      throw storeError('conflict', `model metadata for ${model.id} conflicts with the stored qualification ledger`);
    }
  }
  const models = [...modelMap.values()].sort((a, b) => compareStrings(a.id, b.id));
  if (models.length > LOCAL_AI_QUALIFICATION_MAX_MODELS) throw storeError('limit', `model metadata exceeds ${LOCAL_AI_QUALIFICATION_MAX_MODELS} entries`);
  const observationMap = new Map(existingObservations.map((observation) => [observation.id, observation]));
  for (const observation of incomingObservations) {
    const prior = observationMap.get(observation.id);
    if (prior === undefined) observationMap.set(observation.id, observation);
    else if (observationFingerprint(prior) !== observationFingerprint(observation)) {
      throw storeError('conflict', `observation id ${observation.id} conflicts with a stored observation`);
    }
  }
  const observations = [...observationMap.values()].sort((a, b) => compareStrings(a.id, b.id));
  if (observations.length > LOCAL_AI_QUALIFICATION_MAX_OBSERVATIONS) {
    throw storeError('limit', `observations exceed ${LOCAL_AI_QUALIFICATION_MAX_OBSERVATIONS} entries`);
  }
  validateObservationDigestsAgainstModels(models, observations);
  return { models, observations };
}

function ledgerObservation(observation) {
  return {
    id: observation.id,
    modelId: observation.modelId,
    modelDigest: observation.modelDigest,
    taskClass: observation.taskClass,
    ...(observation.tier !== undefined ? { tier: observation.tier } : {}),
    passed: observation.passed,
    total: observation.total,
    strict: observation.strict,
    ...(observation.harnessVersion !== undefined ? { harnessVersion: observation.harnessVersion } : {}),
    ...(observation.baseline !== undefined ? { baseline: observation.baseline } : {}),
    recordedAt: observation.recordedAt,
    ...(observation.source !== undefined ? { source: observation.source } : {}),
    ...(observation.notes !== undefined ? { notes: observation.notes } : {}),
  };
}

function compactClassBucket(bucket, nowMs) {
  const newest = bucket.newestCountedRecordedAt ?? null;
  return {
    taskClass: bucket.taskClass,
    riskTier: bucket.riskTier,
    status: bucket.status,
    qualified: bucket.qualified,
    passed: bucket.passed,
    total: bucket.total,
    passRate: bucket.passRate,
    passRatePpm: bucket.passRatePpm,
    observationCount: bucket.observationCount,
    newestCountedRecordedAt: newest,
    ageMs: newest !== null ? Math.max(0, nowMs - newest) : null,
    reasonCodes: [...bucket.reasonCodes],
  };
}

function observedSummaryFromReport(report, nowMs) {
  const counted = report.classes.filter((bucket) => bucket.newestCountedRecordedAt !== null);
  const newest = counted.length > 0 ? Math.max(...counted.map((bucket) => bucket.newestCountedRecordedAt)) : null;
  const oldest = counted.length > 0 ? Math.min(...counted.map((bucket) => bucket.oldestCountedRecordedAt ?? bucket.newestCountedRecordedAt)) : null;
  return {
    observationCount: report.summary.observationCount,
    passed: report.summary.passed,
    total: report.summary.total,
    passRate: report.summary.passRate,
    passRatePpm: report.summary.passRatePpm,
    newestCountedRecordedAt: newest,
    oldestCountedRecordedAt: oldest,
    ageMs: newest !== null ? Math.max(0, nowMs - newest) : null,
  };
}

function expiryForReport(report) {
  const qualified = report.classes.filter((bucket) => bucket.qualified === true && bucket.newestCountedRecordedAt !== null);
  if (qualified.length === 0) return null;
  return Math.min(...qualified.map((bucket) => bucket.newestCountedRecordedAt + report.policy.qualificationTtlMs));
}

/**
 * Evaluate every model identity with the existing quality ledger at `now`.
 * Model metadata entries are evaluated exactly by id+digest. Observation-only
 * identities (no metadata yet) are also reported with metadataPresent:false so
 * callers can honestly show why they are not evidence-eligible.
 */
export function evaluateLocalAIQualification({ now, models = [], observations = [], policy = undefined } = {}) {
  if (typeof now !== 'number' || !Number.isFinite(now)) throw storeError('invalid_now', 'now must be a finite epoch-millisecond number');
  const normalizedModels = normalizeModelList(models, 'models');
  const normalizedObservations = normalizeObservationList(observations, 'observations');
  validateObservationDigestsAgainstModels(normalizedModels, normalizedObservations);
  const identities = [];
  const seen = new Set();
  for (const model of normalizedModels) {
    const key = JSON.stringify([model.id, model.digest]);
    if (seen.has(key)) continue;
    seen.add(key);
    identities.push({ metadata: model, metadataPresent: true });
  }
  for (const observation of normalizedObservations) {
    const key = JSON.stringify([observation.modelId, observation.modelDigest]);
    if (seen.has(key)) continue;
    seen.add(key);
    identities.push({ metadata: { id: observation.modelId, digest: observation.modelDigest }, metadataPresent: false });
  }
  const ledgerObservations = normalizedObservations.map(ledgerObservation);
  const results = identities.map(({ metadata, metadataPresent }) => {
    const report = evaluateLocalModelQuality({
      now,
      model: { id: metadata.id, digest: metadata.digest },
      observations: ledgerObservations,
      ...(policy !== undefined && policy !== null ? { policy } : {}),
    });
    return {
      id: metadata.id,
      modelId: metadata.id,
      digest: metadata.digest,
      digestPrefix: digestPrefix(metadata.digest),
      metadataPresent,
      ...(metadataPresent ? {
        weightsBytes: metadata.weightsBytes,
        contextTokensPerSlot: metadata.contextTokensPerSlot,
        ...(metadata.measuredParallelism !== undefined ? { measuredParallelism: metadata.measuredParallelism } : {}),
      } : {}),
      qualifiedTaskClasses: [...report.qualifiedTaskClasses],
      qualifiedQualityTiers: [...report.qualifiedQualityTiers],
      classes: report.classes.map((bucket) => compactClassBucket(bucket, now)),
      observed: observedSummaryFromReport(report, now),
      expiresAt: expiryForReport(report),
      report,
    };
  });
  const reportPolicy = results.length > 0 ? results[0].report.policy : LOCAL_MODEL_QUALITY_LEDGER_POLICY;
  return {
    now,
    policy: reportPolicy,
    models: results,
    counts: {
      modelsEvaluated: results.length,
      metadataModels: normalizedModels.length,
      observationsProvided: normalizedObservations.length,
    },
  };
}

/** Compact evaluation view safe to print from the CLI (no full ledger report). */
export function summarizeLocalAIQualificationEvaluation(evaluation) {
  if (!isRecord(evaluation)) return null;
  return {
    now: evaluation.now,
    policy: evaluation.policy,
    counts: evaluation.counts,
    models: (evaluation.models ?? []).map((result) => ({
      id: result.id,
      modelId: result.modelId,
      digest: result.digest,
      digestPrefix: result.digestPrefix,
      metadataPresent: result.metadataPresent,
      ...(result.metadataPresent ? {
        weightsBytes: result.weightsBytes,
        contextTokensPerSlot: result.contextTokensPerSlot,
        ...(result.measuredParallelism !== undefined ? { measuredParallelism: result.measuredParallelism } : {}),
      } : {}),
      qualifiedTaskClasses: [...result.qualifiedTaskClasses],
      qualifiedQualityTiers: [...result.qualifiedQualityTiers],
      observed: result.observed,
      expiresAt: result.expiresAt,
      classes: result.classes,
    })),
  };
}

function expectedTiersForClasses(taskClasses) {
  return LOCAL_AI_QUALITY_TIERS.filter((tier) => taskClasses.some((taskClass) => LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass] === tier));
}
function sameStringSet(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const as = [...a].sort(compareStrings);
  const bs = [...b].sort(compareStrings);
  return as.every((value, index) => value === bs[index]);
}

/**
 * Strict canonical evidence validation. Calls the W876 canonical validator
 * (normalizeLocalAIQualityEvidence), then adds canonical persisted-evidence
 * rules: issuer must be owner-local-qualification, recordedAt is required and
 * fresh at `now`, and qualifiedQualityTiers must be exactly the ledger risk
 * tiers for qualifiedTaskClasses (no hand-inflated tiers).
 */
export function validateCanonicalLocalAIQualityEvidence(raw, { now = null } = {}) {
  let normalized;
  try {
    normalized = normalizeLocalAIQualityEvidence(raw);
  } catch (error) {
    if (typeof error?.code === 'string' && error.code.startsWith('local_ai_quality/')) throw error;
    throw storeError('invalid_evidence', String(error?.message ?? error).slice(0, 300));
  }
  if (raw.issuer !== LOCAL_AI_QUALIFICATION_ISSUER) {
    throw storeError('untrusted_issuer', `canonical evidence issuer must be ${LOCAL_AI_QUALIFICATION_ISSUER}`);
  }
  const recordedAtMs = parseLocalAIQualificationTimestamp(raw.recordedAt);
  if (recordedAtMs === null) throw storeError('invalid_evidence', 'canonical evidence requires recordedAt as an ISO timestamp or epoch-ms integer');
  if (typeof now === 'number' && Number.isFinite(now)) {
    if (recordedAtMs > now + CLOCK_SKEW_MS) throw storeError('future_dated', 'canonical evidence recordedAt is in the future');
    if (now - recordedAtMs > LOCAL_MODEL_QUALITY_LEDGER_POLICY.qualificationTtlMs) {
      throw storeError('expired', 'canonical evidence is older than the qualification TTL');
    }
  }
  for (const entry of raw.models) {
    const expectedTiers = expectedTiersForClasses(entry.qualifiedTaskClasses);
    if (!sameStringSet(entry.qualifiedQualityTiers, expectedTiers)) {
      throw storeError('tier_mismatch', `qualifiedQualityTiers for ${entry.id} must equal the ledger risk tiers of its qualified task classes`);
    }
    if (entry.recordedAt !== undefined && entry.recordedAt !== null && entry.recordedAt !== '') {
      const modelRecordedMs = parseLocalAIQualificationTimestamp(entry.recordedAt);
      if (modelRecordedMs === null) throw storeError('invalid_evidence', `models[${entry.id}].recordedAt is not a valid timestamp`);
      if (typeof now === 'number' && Number.isFinite(now)) {
        if (modelRecordedMs > now + CLOCK_SKEW_MS) throw storeError('future_dated', `models[${entry.id}].recordedAt is in the future`);
        if (now - modelRecordedMs > LOCAL_MODEL_QUALITY_LEDGER_POLICY.qualificationTtlMs) {
          throw storeError('expired', `models[${entry.id}].recordedAt is older than the qualification TTL`);
        }
      }
    }
  }
  return { normalized, issuer: raw.issuer, recordedAtMs };
}

/**
 * Build a server-owned evidence envelope from a fresh ledger evaluation. Only
 * models with at least one qualified task class are included; every model
 * needs metadata (digest/weightsBytes/contextTokensPerSlot). Returns null when
 * nothing qualifies. The result is strictly validated before returning.
 */
export function buildLocalAIQualityEvidenceFromEvaluation(evaluation, { now } = {}) {
  const nowMs = typeof now === 'number' ? now : evaluation?.now;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw storeError('invalid_now', 'now must be finite to build evidence');
  const qualified = (evaluation?.models ?? []).filter((result) => result.qualifiedTaskClasses.length > 0);
  if (qualified.length === 0) return null;
  const seenIds = new Set();
  const entries = [];
  for (const result of qualified) {
    if (!result.metadataPresent) {
      throw storeError('model_metadata_missing', `qualified model ${result.id} has no model metadata in the qualification ledger input`);
    }
    if (seenIds.has(result.id)) throw storeError('conflict', `multiple qualified identities for model id ${result.id}; only one exact digest descriptor is allowed`);
    seenIds.add(result.id);
    entries.push({
      id: result.id,
      digest: result.digest,
      weightsBytes: result.weightsBytes,
      contextTokensPerSlot: result.contextTokensPerSlot,
      ...(result.measuredParallelism !== undefined ? { measuredParallelism: result.measuredParallelism } : {}),
      qualifiedTaskClasses: [...result.qualifiedTaskClasses],
      qualifiedQualityTiers: [...result.qualifiedQualityTiers],
      evidenceRef: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH,
    });
  }
  entries.sort((a, b) => compareStrings(a.id, b.id));
  const envelope = {
    schema: LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
    trusted: true,
    issuer: LOCAL_AI_QUALIFICATION_ISSUER,
    recordedAt: isoFromMs(nowMs),
    models: entries,
  };
  // Strict canonical validation (W876 validator + canonical issuer/freshness/tier rules).
  validateCanonicalLocalAIQualityEvidence(envelope, { now: nowMs });
  return envelope;
}

// ---------------------------------------------------------------------------
// Filesystem confinement, bounded reads, atomic 0600 writes
// ---------------------------------------------------------------------------

function resolveRealDataDir(dataDir, { create = false } = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '' || dataDir.includes('\0')) {
    throw storeError('invalid_data_dir', 'dataDir must be a non-empty path string');
  }
  const absolute = resolve(dataDir);
  if (create) {
    try { fs.mkdirSync(absolute, { recursive: true, mode: 0o700 }); } catch (error) {
      throw storeError('write_failed', `cannot create data directory: ${String(error?.code ?? 'error')}`);
    }
  }
  let real;
  try { real = fs.realpathSync(absolute); } catch (error) {
    if (error?.code === 'ENOENT' && !create) return null;
    throw storeError('invalid_data_dir', `data directory is not readable: ${String(error?.code ?? 'unreadable')}`);
  }
  let st;
  try { st = fs.lstatSync(real); } catch {
    throw storeError('invalid_data_dir', 'data directory is not readable');
  }
  if (!st.isDirectory()) throw storeError('invalid_data_dir', 'dataDir must be a directory');
  const uid = runtimeUid();
  if (uid !== null && st.uid !== uid) throw storeError('not_owner', 'data directory is not owned by the runtime user');
  return real;
}

function qualificationPaths(realDataDir) {
  const dir = join(realDataDir, LOCAL_AI_QUALIFICATION_DIR);
  return {
    realDataDir,
    dir,
    evidencePath: join(dir, LOCAL_AI_QUALITY_EVIDENCE_FILENAME),
    ledgerPath: join(dir, LOCAL_AI_QUALIFICATION_LEDGER_FILENAME),
  };
}

function ensureQualificationDir(dataDir) {
  const realDataDir = resolveRealDataDir(dataDir, { create: true });
  const paths = qualificationPaths(realDataDir);
  let st = null;
  try { st = fs.lstatSync(paths.dir); } catch (error) {
    if (error?.code !== 'ENOENT') throw storeError('unreadable', `qualification directory is not readable: ${String(error?.code ?? 'unreadable')}`);
  }
  if (st === null) {
    try { fs.mkdirSync(paths.dir, { mode: 0o700 }); } catch (error) {
      if (error?.code !== 'EEXIST') throw storeError('write_failed', `cannot create qualification directory: ${String(error?.code ?? 'error')}`);
    }
    try { st = fs.lstatSync(paths.dir); } catch {
      throw storeError('write_failed', 'cannot stat qualification directory');
    }
  }
  if (st.isSymbolicLink()) throw storeError('symlink', 'qualification directory must not be a symlink');
  if (!st.isDirectory()) throw storeError('invalid_path', 'qualification path is not a directory');
  const uid = runtimeUid();
  if (uid !== null && st.uid !== uid) throw storeError('not_owner', 'qualification directory is not owned by the runtime user');
  if ((st.mode & 0o022) !== 0) throw storeError('permissions', 'qualification directory must not be group/other writable');
  let realDir;
  try { realDir = fs.realpathSync(paths.dir); } catch {
    throw storeError('unreadable', 'qualification directory is not readable');
  }
  if (realDir !== paths.dir) throw storeError('symlink', 'qualification directory must not traverse a symlink or escape the data directory');
  return { ...paths, realDir };
}

function readConfinedDirConfinement(realDataDir) {
  const paths = qualificationPaths(realDataDir);
  let st;
  try { st = fs.lstatSync(paths.dir); } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw storeError('unreadable', `qualification directory is not readable: ${String(error?.code ?? 'unreadable')}`);
  }
  if (st.isSymbolicLink()) throw storeError('symlink', 'qualification directory must not be a symlink');
  if (!st.isDirectory()) throw storeError('invalid_path', 'qualification path is not a directory');
  const uid = runtimeUid();
  if (uid !== null && st.uid !== uid) throw storeError('not_owner', 'qualification directory is not owned by the runtime user');
  if ((st.mode & 0o022) !== 0) throw storeError('permissions', 'qualification directory must not be group/other writable');
  let realDir;
  try { realDir = fs.realpathSync(paths.dir); } catch {
    throw storeError('unreadable', 'qualification directory is not readable');
  }
  if (realDir !== paths.dir) throw storeError('outside_confinement', 'qualification directory escapes the data directory');
  return { ...paths, realDir };
}

/**
 * Read a regular file confined to `root` (a real path directory): final path
 * must equal join(root, basename(path)), must not be a symlink, must be owned
 * by the runtime user, exactly 0600, <= maxBytes, and is opened with O_NOFOLLOW
 * with fstat re-verification. Returns { exists:false } for ENOENT.
 */
function readRegularFileConfined(path, { root, maxBytes, requireMode = true }) {
  let lst;
  try { lst = fs.lstatSync(path); } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, text: null };
    throw storeError('unreadable', `qualification file is not readable: ${String(error?.code ?? 'unreadable')}`);
  }
  if (lst.isSymbolicLink()) throw storeError('symlink', 'qualification evidence/store must not be a symlink');
  if (!lst.isFile()) throw storeError('not_regular', 'qualification evidence/store must be a regular file');
  const uid = runtimeUid();
  if (uid !== null && lst.uid !== uid) throw storeError('not_owner', 'qualification file is not owned by the runtime user');
  if (requireMode && (lst.mode & 0o777) !== 0o600) throw storeError('permissions', 'qualification file must have mode 0600');
  if (Number(lst.size) > maxBytes) throw storeError('too_large', `qualification file exceeds ${maxBytes} bytes`);
  let real;
  try { real = fs.realpathSync(path); } catch (error) {
    throw storeError('unreadable', `qualification file is not readable: ${String(error?.code ?? 'unreadable')}`);
  }
  const expected = join(root, basename(path));
  if (real !== expected) throw storeError('outside_confinement', 'qualification file escapes its confined directory');
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd = null;
  try {
    fd = fs.openSync(path, flags);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw storeError('not_regular', 'qualification file must be a regular file');
    if (st.dev !== lst.dev || st.ino !== lst.ino) throw storeError('changed_during_read', 'qualification file changed while being opened');
    if (uid !== null && st.uid !== uid) throw storeError('not_owner', 'qualification file is not owned by the runtime user');
    if (requireMode && (st.mode & 0o777) !== 0o600) throw storeError('permissions', 'qualification file must have mode 0600');
    if (Number(st.size) > maxBytes) throw storeError('too_large', `qualification file exceeds ${maxBytes} bytes`);
    const chunks = [];
    const buffer = Buffer.alloc(Math.min(16 * 1024, maxBytes + 1));
    let total = 0;
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      total += read;
      if (total > maxBytes) throw storeError('too_large', `qualification file exceeds ${maxBytes} bytes`);
      chunks.push(Buffer.from(buffer.subarray(0, read)));
    }
    return { exists: true, text: Buffer.concat(chunks, total).toString('utf8') };
  } catch (error) {
    if (error instanceof LocalAIQualificationStoreError) throw error;
    throw storeError('unreadable', `qualification file is not readable: ${String(error?.code ?? 'unreadable')}`);
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* best effort */ } }
  }
}

function writeFileAtomicConfined({ root, path, text, maxBytes }) {
  const textBytes = Buffer.byteLength(text, 'utf8');
  if (textBytes > maxBytes) throw storeError('too_large', `qualification file would exceed ${maxBytes} bytes`);
  if (dirname(path) !== root) throw storeError('outside_confinement', 'qualification write path is outside its confined directory');
  let existing = null;
  try { existing = fs.lstatSync(path); } catch (error) { if (error?.code !== 'ENOENT') throw storeError('write_failed', `cannot stat qualification target: ${String(error?.code ?? 'error')}`); }
  if (existing !== null) {
    if (existing.isSymbolicLink()) throw storeError('symlink', 'qualification target must not be a symlink');
    if (!existing.isFile()) throw storeError('not_regular', 'qualification target must be a regular file');
    const uid = runtimeUid();
    if (uid !== null && existing.uid !== uid) throw storeError('not_owner', 'qualification target is not owned by the runtime user');
  }
  const tmp = join(root, `.${basename(path)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  let fd = null;
  try {
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(tmp, flags, 0o600);
    try { fs.fchmodSync(fd, 0o600); } catch { /* mode is already 0600 via open */ }
    fs.writeFileSync(fd, text, { encoding: 'utf8' });
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, path);
    try {
      const dfd = fs.openSync(root, fs.constants.O_RDONLY);
      try { fs.fsyncSync(dfd); } catch { /* directory fsync is best effort on some filesystems */ }
      fs.closeSync(dfd);
    } catch { /* best effort */ }
  } catch (error) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* best effort */ } }
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    if (error instanceof LocalAIQualificationStoreError) throw error;
    throw storeError('write_failed', `atomic qualification write failed: ${String(error?.code ?? error)}`);
  }
}

function withQualificationLock(paths, fn) {
  const lockPath = join(paths.dir, `.${LOCAL_AI_QUALIFICATION_LEDGER_FILENAME}.lock`);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
  let fd = null;
  while (fd === null) {
    try {
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
      fd = fs.openSync(lockPath, flags, 0o600);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw storeError('write_failed', `cannot acquire qualification lock: ${String(error?.code ?? 'error')}`);
      try {
        const st = fs.lstatSync(lockPath);
        if (!st.isSymbolicLink() && Date.now() - st.mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lockPath);
      } catch { /* lock may have disappeared */ }
      if (Date.now() > deadline) throw storeError('lock_timeout', 'timed out waiting for the qualification store lock');
      Atomics.wait(waitBuffer, 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* best effort */ }
    try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// Observation ledger store (bounded atomic reads/writes)
// ---------------------------------------------------------------------------

function parseLedgerText(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw storeError('invalid_json', 'qualification ledger is not valid JSON'); }
  if (!isRecord(raw)) throw storeError('invalid_ledger', 'qualification ledger must be a JSON object');
  for (const key of Object.keys(raw)) {
    if (!['schema', 'models', 'observations'].includes(key)) throw storeError('invalid_ledger', `qualification ledger has unknown field ${key}`);
  }
  if (raw.schema !== LOCAL_AI_QUALIFICATION_LEDGER_SCHEMA) throw storeError('invalid_ledger', `qualification ledger schema must be ${LOCAL_AI_QUALIFICATION_LEDGER_SCHEMA}`);
  let models;
  let observations;
  try {
    models = normalizeModelList(raw.models ?? [], 'ledger.models');
    observations = normalizeObservationList(raw.observations ?? [], 'ledger.observations');
  } catch (error) {
    throw storeError('invalid_ledger', String(error?.message ?? error).slice(0, 300));
  }
  validateObservationDigestsAgainstModels(models, observations);
  return { models, observations };
}

function serializeLedger(models, observations) {
  return `${JSON.stringify({
    schema: LOCAL_AI_QUALIFICATION_LEDGER_SCHEMA,
    models: [...models].sort((a, b) => compareStrings(a.id, b.id)),
    observations: [...observations].sort((a, b) => compareStrings(a.id, b.id)),
  }, null, 2)}\n`;
}

function readLedgerInternal({ dataDir }) {
  const realDataDir = resolveRealDataDir(dataDir, { create: false });
  if (realDataDir === null) return { exists: false, models: [], observations: [], displayPath: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH };
  const paths = readConfinedDirConfinement(realDataDir);
  if (paths === null) return { exists: false, models: [], observations: [], displayPath: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH };
  const read = readRegularFileConfined(paths.ledgerPath, {
    root: paths.realDir, maxBytes: LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES, requireMode: true,
  });
  if (!read.exists) return { exists: false, models: [], observations: [], displayPath: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH };
  const parsed = parseLedgerText(read.text);
  return {
    exists: true, models: parsed.models, observations: parsed.observations,
    displayPath: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH,
  };
}

/**
 * Read the bounded observation ledger (read-only). Missing dataDir or missing
 * ledger returns { exists:false, models:[], observations:[] }; unsafe/corrupt
 * files throw LocalAIQualificationStoreError fail-closed.
 */
export function readLocalAIQualificationLedger({ dataDir } = {}) {
  return readLedgerInternal({ dataDir });
}

function writeLedgerAtomic(paths, models, observations) {
  const text = serializeLedger(models, observations);
  if (Buffer.byteLength(text, 'utf8') > LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES) {
    throw storeError('too_large', `qualification ledger would exceed ${LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES} bytes`);
  }
  writeFileAtomicConfined({ root: paths.realDir, path: paths.ledgerPath, text, maxBytes: LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES });
}

/**
 * Append validated observations (and optional model metadata) to the bounded
 * server data-dir observation ledger. Idempotent for identical records;
 * conflicting duplicate ids/metadata are rejected. Atomic 0600 write.
 */
export function appendLocalAIQualificationObservations({ dataDir, models = [], observations = [], now = Date.now() } = {}) {
  if (!Number.isFinite(now)) throw storeError('invalid_now', 'now must be finite');
  const paths = ensureQualificationDir(dataDir);
  const incomingModels = normalizeModelList(models, 'models');
  const incomingObservations = normalizeObservationList(observations, 'observations');
  return withQualificationLock(paths, () => {
    const existing = readLedgerInternal({ dataDir });
    const merged = mergeLocalAIQualificationData(
      { models: existing.models, observations: existing.observations },
      { models: incomingModels, observations: incomingObservations },
    );
    writeLedgerAtomic(paths, merged.models, merged.observations);
    return {
      path: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH,
      modelCount: merged.models.length,
      observationCount: merged.observations.length,
      addedModels: merged.models.length - existing.models.length,
      addedObservations: merged.observations.length - existing.observations.length,
      models: merged.models,
      observations: merged.observations,
    };
  });
}

function computeIngestPlan({ existing, models, observations, now }) {
  const merged = mergeLocalAIQualificationData(
    { models: existing?.models ?? [], observations: existing?.observations ?? [] },
    { models, observations },
  );
  const evaluation = evaluateLocalAIQualification({ now, models: merged.models, observations: merged.observations });
  const envelope = buildLocalAIQualityEvidenceFromEvaluation(evaluation, { now });
  const ledgerText = serializeLedger(merged.models, merged.observations);
  if (Buffer.byteLength(ledgerText, 'utf8') > LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES) {
    throw storeError('too_large', `qualification ledger would exceed ${LOCAL_AI_QUALIFICATION_LEDGER_MAX_BYTES} bytes`);
  }
  return { merged, evaluation, envelope, ledgerText };
}

/**
 * Dry-run helper: merge inputs with the existing ledger (read-only), evaluate
 * through the ledger at `now`, and return the prospective envelope. Writes
 * nothing. dataDir is optional; when supplied the existing ledger is included.
 */
export function planLocalAIQualificationIngest({ dataDir = null, models = [], observations = [], now = Date.now() } = {}) {
  if (!Number.isFinite(now)) throw storeError('invalid_now', 'now must be finite');
  const existing = dataDir !== null && dataDir !== undefined ? readLedgerInternal({ dataDir }) : { exists: false, models: [], observations: [] };
  const plan = computeIngestPlan({
    existing, models: normalizeModelList(models, 'models'), observations: normalizeObservationList(observations, 'observations'), now,
  });
  return {
    now,
    qualifies: plan.envelope !== null,
    envelope: plan.envelope,
    evaluation: plan.evaluation,
      ledger: {
        path: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH,
        exists: existing.exists,
        modelCount: plan.merged.models.length,
        observationCount: plan.merged.observations.length,
        storedModelMetadataCount: plan.merged.models.length,
        storedObservationCount: plan.merged.observations.length,
        addedModels: plan.merged.models.length - existing.models.length,
        addedObservations: plan.merged.observations.length - existing.observations.length,
      },
    evidence: { path: LOCAL_AI_QUALIFICATION_EVIDENCE_DISPLAY_PATH, wouldWrite: plan.envelope !== null, written: false },
    ledgerText: plan.ledgerText,
  };
}

/**
 * Explicit server-side ingestion: append observations to the ledger and write
 * the canonical evidence envelope ONLY when ledger evaluation qualifies at
 * least one model/task class. Invalid metadata, conflicts and bounds fail
 * before anything is written. The ledger is written even when nothing
 * qualifies (so observations accumulate and `insufficient_data` is honest);
 * the evidence file is written only for a non-null qualified envelope.
 */
export function ingestLocalAIQualificationObservations({ dataDir, models = [], observations = [], now = Date.now() } = {}) {
  if (!Number.isFinite(now)) throw storeError('invalid_now', 'now must be finite');
  const paths = ensureQualificationDir(dataDir);
  const incomingModels = normalizeModelList(models, 'models');
  const incomingObservations = normalizeObservationList(observations, 'observations');
  return withQualificationLock(paths, () => {
    const existing = readLedgerInternal({ dataDir });
    const plan = computeIngestPlan({ existing, models: incomingModels, observations: incomingObservations, now });
    // Validate the evidence envelope BEFORE any write so a metadata gap cannot
    // leave a half-applied ingest.
    if (plan.envelope !== null) validateCanonicalLocalAIQualityEvidence(plan.envelope, { now });
    writeLedgerAtomic(paths, plan.merged.models, plan.merged.observations);
    let evidenceWritten = false;
    if (plan.envelope !== null) {
      const evidenceText = `${JSON.stringify(plan.envelope, null, 2)}\n`;
      writeFileAtomicConfined({
        root: paths.realDir, path: paths.evidencePath, text: evidenceText, maxBytes: LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES,
      });
      evidenceWritten = true;
    }
    return {
      now,
      qualifies: plan.envelope !== null,
      envelope: plan.envelope,
      evaluation: plan.evaluation,
      ledger: {
        path: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH,
        modelCount: plan.merged.models.length,
        observationCount: plan.merged.observations.length,
        storedModelMetadataCount: plan.merged.models.length,
        storedObservationCount: plan.merged.observations.length,
        addedModels: plan.merged.models.length - existing.models.length,
        addedObservations: plan.merged.observations.length - existing.observations.length,
        written: true,
      },
      evidence: {
        path: LOCAL_AI_QUALIFICATION_EVIDENCE_DISPLAY_PATH,
        written: evidenceWritten,
      },
    };
  });
}

/** Explicit atomic write of a validated canonical evidence envelope (0600). */
export function writeLocalAIQualityEvidence({ dataDir, envelope, now = Date.now() } = {}) {
  if (!Number.isFinite(now)) throw storeError('invalid_now', 'now must be finite');
  const validated = validateCanonicalLocalAIQualityEvidence(envelope, { now });
  if (validated.normalized.size === 0) throw storeError('invalid_evidence', 'evidence has no models');
  const paths = ensureQualificationDir(dataDir);
  return withQualificationLock(paths, () => {
    const text = `${JSON.stringify(envelope, null, 2)}\n`;
    writeFileAtomicConfined({ root: paths.realDir, path: paths.evidencePath, text, maxBytes: LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES });
    return { path: LOCAL_AI_QUALIFICATION_EVIDENCE_DISPLAY_PATH, written: true, modelIds: [...validated.normalized.keys()] };
  });
}

// ---------------------------------------------------------------------------
// Canonical trusted evidence loading (fail closed)
// ---------------------------------------------------------------------------

function loadedResult({ configured, trusted, models = new Map(), modelIds = [], error = null, source = 'canonical', path = null, status = 'absent', present = false, issuer = null, recordedAt = null, recordedAtMs = null, expiresAtByModel = null, ledgerUsed = false, explicit = false }) {
  return Object.freeze({
    configured: configured === true,
    trusted: trusted === true,
    models,
    modelIds: Object.freeze([...modelIds]),
    error: error ?? null,
    source,
    path: path ?? null,
    status,
    present: present === true,
    issuer: issuer ?? null,
    recordedAt: recordedAt ?? null,
    recordedAtMs: recordedAtMs ?? null,
    expiresAtByModel: expiresAtByModel ? Object.freeze({ ...expiresAtByModel }) : null,
    ledgerUsed: ledgerUsed === true,
    explicit: explicit === true,
  });
}

function emptyAbsent(source, path) {
  return loadedResult({ configured: false, trusted: false, source, path, status: 'absent', present: false });
}

/**
 * Load + strictly validate the canonical persisted evidence at:
 *   - env VANTHOR_LOCAL_AI_QUALITY_EVIDENCE (server-owned absolute normalized
 *     path; file must be a 0600 regular file not a symlink, owned by runtime
 *     user, confined to its real parent directory), else
 *   - <dataDir>/local-ai/quality-evidence.v1.json (confined to the real data
 *     dir; local-ai directory must not be a symlink / group-writable).
 * NEVER throws. Missing returns configured:false/trusted:false. Any invalid,
 * untrusted, stale, symlinked, wrong-mode, oversized or ledger-mismatched file
 * returns configured:true/trusted:false with a bounded error and qualifies
 * nothing.
 */
export function loadCanonicalLocalAIQualityEvidence({ dataDir, env = process.env, now = Date.now(), envVar = LOCAL_AI_QUALIFICATION_ENV_VAR } = {}) {
  const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  let source = 'canonical';
  let displayPath = LOCAL_AI_QUALIFICATION_EVIDENCE_DISPLAY_PATH;
  let configured = false;
  let present = false;
  try {
    let text = null;
    let absolutePath = null;
    let evidenceRoot = null;
    const envRaw = env && typeof env === 'object' ? env[envVar] : undefined;
    const envSet = envRaw !== undefined && envRaw !== null && String(envRaw).trim() !== '';
    if (envSet) {
      source = 'env';
      configured = true;
      if (typeof envRaw !== 'string') throw storeError('invalid_path', 'evidence environment path must be a string');
      const trimmed = envRaw.trim();
      if (!isAbsolute(trimmed) || trimmed.length > 4096 || trimmed.includes('\0')) {
        throw storeError('invalid_path', 'evidence environment path must be an absolute path');
      }
      if (resolve(trimmed) !== trimmed) throw storeError('invalid_path', 'evidence environment path must be normalized (no . or .. segments)');
      const base = basename(trimmed);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(base)) throw storeError('invalid_path', 'evidence environment basename is invalid');
      let realParent;
      try { realParent = fs.realpathSync(dirname(trimmed)); } catch (error) {
        throw storeError('path_unreadable', `evidence directory is not readable: ${String(error?.code ?? 'unreadable')}`);
      }
      let parentStat;
      try { parentStat = fs.lstatSync(realParent); } catch {
        throw storeError('path_unreadable', 'evidence directory is not readable');
      }
      if (!parentStat.isDirectory()) throw storeError('invalid_path', 'evidence parent is not a directory');
      const uid = runtimeUid();
      if (uid !== null && parentStat.uid !== uid) throw storeError('not_owner', 'evidence directory is not owned by the runtime user');
      evidenceRoot = realParent;
      absolutePath = join(realParent, base);
      displayPath = base;
      const read = readRegularFileConfined(absolutePath, { root: evidenceRoot, maxBytes: LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES, requireMode: true });
      if (!read.exists) throw storeError('path_unreadable', 'evidence file does not exist');
      text = read.text;
      present = true;
    } else {
      const realDataDir = resolveRealDataDir(dataDir, { create: false });
      if (realDataDir === null) return emptyAbsent('canonical', displayPath);
      const paths = readConfinedDirConfinement(realDataDir);
      if (paths === null) return emptyAbsent('canonical', displayPath);
      evidenceRoot = paths.realDir;
      absolutePath = paths.evidencePath;
      const read = readRegularFileConfined(absolutePath, { root: evidenceRoot, maxBytes: LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES, requireMode: true });
      if (!read.exists) return emptyAbsent('canonical', displayPath);
      text = read.text;
      configured = true;
      present = true;
    }
    let raw;
    try { raw = JSON.parse(text); } catch { throw storeError('invalid_json', 'evidence file is not valid JSON'); }
    const validated = validateCanonicalLocalAIQualityEvidence(raw, { now: nowMs });
    const normalized = validated.normalized;
    const expiresAtByModel = {};
    let ledgerUsed = false;
    // If an observation ledger exists it is authoritative: envelope metadata,
    // qualified classes/tiers and TTL must still match a fresh evaluation.
    const hasStoreDir = typeof dataDir === 'string' && dataDir.trim() !== '';
    const ledger = hasStoreDir ? readLedgerInternal({ dataDir }) : { exists: false, models: [], observations: [] };
    if (ledger.exists) {
      ledgerUsed = true;
      for (const [id, entry] of normalized) {
        const storedModel = ledger.models.find((model) => model.id === id) ?? null;
        if (storedModel === null) throw storeError('ledger_mismatch', `qualification ledger has no model metadata for ${id}`);
        if (modelFingerprint(storedModel) !== modelFingerprint(entry.model)) {
          throw storeError('ledger_mismatch', `evidence model metadata for ${id} does not match the qualification ledger`);
        }
      }
      const ledgerObservations = ledger.observations.map(ledgerObservation);
      for (const [id, entry] of normalized) {
        const report = evaluateLocalModelQuality({
          now: nowMs, model: { id, digest: entry.model.digest }, observations: ledgerObservations,
        });
        if (!sameStringSet(report.qualifiedTaskClasses, entry.report.qualifiedTaskClasses)
            || !sameStringSet(report.qualifiedQualityTiers, entry.report.qualifiedQualityTiers)) {
          throw storeError('ledger_mismatch', `evidence for ${id} no longer matches the qualification ledger evaluation`);
        }
        const qualifiedBuckets = report.classes.filter((bucket) => bucket.qualified === true && bucket.newestCountedRecordedAt !== null);
        if (qualifiedBuckets.length === 0) throw storeError('ledger_mismatch', `qualification ledger has no currently qualified class for ${id}`);
        const expiresAt = Math.min(...qualifiedBuckets.map((bucket) => bucket.newestCountedRecordedAt + report.policy.qualificationTtlMs));
        if (nowMs > expiresAt) throw storeError('expired', `qualification for ${id} is no longer fresh at the injected clock`);
        expiresAtByModel[id] = expiresAt;
      }
    } else {
      for (const id of normalized.keys()) {
        expiresAtByModel[id] = validated.recordedAtMs + LOCAL_MODEL_QUALITY_LEDGER_POLICY.qualificationTtlMs;
      }
    }
    const models = new Map();
    for (const [id, entry] of normalized) {
      models.set(id, Object.freeze({ ...entry, expiresAt: expiresAtByModel[id] }));
    }
    return loadedResult({
      configured: true, trusted: true, models, modelIds: [...models.keys()], error: null, source, path: displayPath,
      status: 'qualified', present: true, issuer: validated.issuer, recordedAt: isoFromMs(validated.recordedAtMs),
      recordedAtMs: validated.recordedAtMs, expiresAtByModel, ledgerUsed,
    });
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'local_ai_quality/invalid';
    const message = String(error?.message ?? error).slice(0, 300);
    const status = code === 'local_ai_quality/expired' ? 'expired' : 'invalid';
    return loadedResult({
      configured: true, trusted: false, models: new Map(), modelIds: [], error: Object.freeze({ code, message }),
      source, path: displayPath, status, present,
    });
  }
}

/**
 * Resolve the quality evidence input for createApp:
 *   - explicit app option (object or path) => unchanged W876 loader semantics
 *     (server-owned test/operator seam; not the canonical persisted registry);
 *   - otherwise => canonical persisted evidence loader above.
 */
export function resolveLocalAIQualityEvidenceAtBoot({ explicit = null, dataDir = null, env = process.env, now = Date.now(), envVar = LOCAL_AI_QUALIFICATION_ENV_VAR } = {}) {
  if (explicit !== null && explicit !== undefined) {
    const loaded = loadLocalAIQualityEvidence(explicit);
    return Object.freeze({
      ...loaded,
      source: 'explicit',
      path: null,
      status: loaded.trusted ? 'qualified' : (loaded.configured ? 'invalid' : 'absent'),
      present: loaded.configured === true,
      explicit: true,
      ledgerUsed: false,
    });
  }
  return loadCanonicalLocalAIQualityEvidence({ dataDir, env, now, envVar });
}

// ---------------------------------------------------------------------------
// Read-only status projection
// ---------------------------------------------------------------------------

function aggregateObserved(evaluation, nowMs) {
  if (!evaluation) {
    return {
      available: false, observationCount: null, passed: null, total: null, passRate: null, passRatePpm: null,
      newestCountedRecordedAt: null, oldestCountedRecordedAt: null, ageMs: null,
    };
  }
  const summaries = evaluation.models.map((result) => result.observed);
  const observationCount = summaries.reduce((sum, item) => sum + item.observationCount, 0);
  const passed = summaries.reduce((sum, item) => sum + item.passed, 0);
  const total = summaries.reduce((sum, item) => sum + item.total, 0);
  const newestList = summaries.map((item) => item.newestCountedRecordedAt).filter((value) => typeof value === 'number');
  const oldestList = summaries.map((item) => item.oldestCountedRecordedAt).filter((value) => typeof value === 'number');
  const newest = newestList.length > 0 ? Math.max(...newestList) : null;
  const oldest = oldestList.length > 0 ? Math.min(...oldestList) : null;
  return {
    available: true,
    observationCount,
    passed,
    total,
    passRate: total > 0 ? passed / total : null,
    passRatePpm: total > 0 ? Math.floor((passed * 1_000_000) / total) : null,
    newestCountedRecordedAt: newest,
    oldestCountedRecordedAt: oldest,
    ageMs: newest !== null ? Math.max(0, nowMs - newest) : null,
  };
}

/**
 * Build the owner-only read-only qualification projection. For canonical/env
 * evidence it re-loads read-only at `now`, so age/TTL/ledger changes are
 * reflected honestly; it never mutates state. Explicit app-option evidence is
 * projected from the loaded result (as W876 semantics) plus any read-only
 * ledger observation evaluation available in dataDir.
 */
export function buildLocalAIQualificationStatus({ loaded = null, dataDir = null, env = process.env, now = Date.now(), mode = 'governed', envVar = LOCAL_AI_QUALIFICATION_ENV_VAR } = {}) {
  const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const explicit = Boolean(loaded && (loaded.explicit === true || loaded.source === 'explicit'));
  const effective = explicit ? loaded : loadCanonicalLocalAIQualityEvidence({ dataDir, env, now: nowMs, envVar });
  let ledger = null;
  try { ledger = readLedgerInternal({ dataDir }); } catch { ledger = null; }
  let evaluation = null;
  if (ledger && ledger.exists) {
    try {
      evaluation = evaluateLocalAIQualification({ now: nowMs, models: ledger.models, observations: ledger.observations });
    } catch { evaluation = null; }
  }
  const evalById = new Map((evaluation?.models ?? []).map((result) => [result.id, result]));
  const models = [];
  if (effective.trusted && effective.models instanceof Map) {
    for (const [id, entry] of effective.models) {
      const descriptor = entry.model;
      const evaluated = evalById.get(id) ?? null;
      const expiresAt = typeof entry.expiresAt === 'number' ? entry.expiresAt
        : (effective.expiresAtByModel && typeof effective.expiresAtByModel[id] === 'number' ? effective.expiresAtByModel[id] : null);
      models.push({
        id,
        modelId: id,
        digest: descriptor.digest,
        digestPrefix: digestPrefix(descriptor.digest),
        weightsBytes: descriptor.weightsBytes,
        contextTokensPerSlot: descriptor.contextTokensPerSlot,
        measuredParallelism: descriptor.measuredParallelism ?? null,
        qualifiedTaskClasses: [...entry.report.qualifiedTaskClasses],
        qualifiedQualityTiers: [...entry.report.qualifiedQualityTiers],
        evidenceRecordedAt: effective.recordedAt ?? null,
        expiresAt: expiresAt !== null ? isoFromMs(expiresAt) : null,
        ageMs: evaluated ? evaluated.observed.ageMs : (effective.recordedAtMs !== null ? Math.max(0, nowMs - effective.recordedAtMs) : null),
        observed: evaluated ? evaluated.observed : null,
        classes: evaluated ? evaluated.classes : [],
      });
    }
  } else if (evaluation) {
    for (const result of evaluation.models) {
      models.push({
        id: result.id,
        modelId: result.modelId,
        digest: result.digest,
        digestPrefix: result.digestPrefix,
        weightsBytes: result.metadataPresent ? result.weightsBytes : null,
        contextTokensPerSlot: result.metadataPresent ? result.contextTokensPerSlot : null,
        measuredParallelism: result.metadataPresent && result.measuredParallelism !== undefined ? result.measuredParallelism : null,
        qualifiedTaskClasses: [],
        qualifiedQualityTiers: [],
        evidenceRecordedAt: null,
        expiresAt: null,
        ageMs: result.observed.ageMs,
        observed: result.observed,
        classes: result.classes,
      });
    }
  }
  const whyNotQualified = [];
  if (!effective.trusted) {
    whyNotQualified.push({
      modelId: null,
      taskClass: null,
      status: effective.configured ? (effective.status === 'expired' ? 'stale' : 'invalid') : 'not_configured',
      code: effective.error?.code ?? 'local_ai_quality/not_configured',
      detail: effective.error?.message ?? 'no trusted qualification evidence loaded',
    });
  }
  for (const model of models) {
    for (const bucket of model.classes) {
      if (bucket.status !== 'qualified') {
        whyNotQualified.push({
          modelId: model.id,
          taskClass: bucket.taskClass,
          status: bucket.status,
          passed: bucket.passed,
          total: bucket.total,
          passRate: bucket.passRate,
          reasonCodes: bucket.reasonCodes,
        });
      }
    }
  }
  let status;
  if (effective.trusted) status = 'qualified';
  else if (!effective.configured) status = 'not_configured';
  else if (effective.status === 'expired') status = 'expired';
  else status = 'invalid';
  const ageMs = effective.trusted && effective.recordedAtMs !== null ? Math.max(0, nowMs - effective.recordedAtMs) : null;
  return {
    schema: LOCAL_AI_QUALIFICATION_STATUS_SCHEMA,
    readOnly: true,
    sideEffects: false,
    mutatesEvidence: false,
    mode,
    asOf: nowMs,
    asOfIso: isoFromMs(nowMs),
    configured: effective.configured === true,
    source: effective.source ?? 'none',
    path: effective.path ?? null,
    trusted: effective.trusted === true,
    valid: effective.trusted === true,
    status,
    reason: effective.trusted ? null : (effective.error?.code ?? 'local_ai_quality/not_configured'),
    error: effective.error ?? null,
    issuer: effective.trusted ? (effective.issuer ?? null) : null,
    recordedAt: effective.trusted ? (effective.recordedAt ?? null) : null,
    ageMs,
    ledgerUsed: effective.ledgerUsed === true,
    ledger: {
      path: LOCAL_AI_QUALIFICATION_LEDGER_DISPLAY_PATH,
      exists: Boolean(ledger && ledger.exists),
      storedObservationCount: ledger && ledger.exists ? ledger.observations.length : 0,
      modelCount: ledger && ledger.exists ? ledger.models.length : 0,
    },
    policy: {
      minSamples: LOCAL_MODEL_QUALITY_LEDGER_POLICY.minSamples,
      minPassRate: LOCAL_MODEL_QUALITY_LEDGER_POLICY.minPassRate,
      maxAgeMs: LOCAL_MODEL_QUALITY_LEDGER_POLICY.maxAgeMs,
      qualificationTtlMs: LOCAL_MODEL_QUALITY_LEDGER_POLICY.qualificationTtlMs,
      requireStrict: LOCAL_MODEL_QUALITY_LEDGER_POLICY.requireStrict,
    },
    models,
    observed: aggregateObserved(evaluation, nowMs),
    whyNotQualified,
  };
}

// ---------------------------------------------------------------------------
// Owner-only read-only GET route
// ---------------------------------------------------------------------------

export const LOCAL_AI_QUALIFICATION_STATUS_ERRORS = Object.freeze({
  authRequired: 'auth/not-signed-in',
  notOwner: 'authz/forbidden',
  methodNotAllowed: 'local_ai_quality/method_not_allowed',
  statusUnavailable: 'local_ai_quality/status_unavailable',
});

function statusOutcome(status, body) {
  return { status, headers: { 'cache-control': 'no-store' }, body };
}

/**
 * Framework-free status handler (GET only, owner only, read-only, no query/
 * request fields other than the verified auth context). Mirrors the owner
 * gate in storageAdmissionApi: when auth is enabled signed-out is 401 and a
 * signed-in non-owner is 403; with auth disabled the local request is the
 * implicit owner. In legacy mode a supplied non-owner context is still denied.
 */
export function createLocalAIQualificationStatusHandler({ getStatus, isOwner, authGateEnabled = () => true, now = () => Date.now() } = {}) {
  if (typeof getStatus !== 'function') throw new TypeError('createLocalAIQualificationStatusHandler requires getStatus');
  return async function handleLocalAIQualificationStatus(ctx = {}) {
    let gateEnabled = true;
    try { gateEnabled = typeof authGateEnabled === 'function' ? Boolean(authGateEnabled()) : Boolean(authGateEnabled); } catch { gateEnabled = true; }
    const authContext = ctx.authContext ?? null;
    if (gateEnabled) {
      if (!authContext) return statusOutcome(401, { error: 'not signed in', code: LOCAL_AI_QUALIFICATION_STATUS_ERRORS.authRequired });
      if (typeof isOwner !== 'function' || !isOwner(authContext)) return statusOutcome(403, { error: 'instance owner required', code: LOCAL_AI_QUALIFICATION_STATUS_ERRORS.notOwner });
    } else if (authContext && typeof isOwner === 'function' && !isOwner(authContext)) {
      return statusOutcome(403, { error: 'instance owner required', code: LOCAL_AI_QUALIFICATION_STATUS_ERRORS.notOwner });
    }
    if (ctx.method !== undefined && ctx.method !== 'GET') {
      return statusOutcome(405, { error: 'method not allowed; use GET', code: LOCAL_AI_QUALIFICATION_STATUS_ERRORS.methodNotAllowed });
    }
    try {
      const status = await getStatus({ now: typeof now === 'function' ? now() : Date.now() });
      return statusOutcome(200, status);
    } catch {
      return statusOutcome(500, { error: 'qualification status is unavailable', code: LOCAL_AI_QUALIFICATION_STATUS_ERRORS.statusUnavailable });
    }
  };
}

/**
 * Register GET-only status route. Non-GET is not registered (404). Owner-only
 * recheck in addition to the central app auth gate. No mutation route exists.
 */
export function registerLocalAIQualificationRoute(app, deps = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('registerLocalAIQualificationRoute requires an app with get(path, handler)');
  const handler = createLocalAIQualificationStatusHandler(deps);
  app.get(LOCAL_AI_QUALIFICATION_STATUS_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}

// Re-export for callers/tests that only import this module.
export { LOCAL_AI_QUALITY_EVIDENCE_SCHEMA, LOCAL_AI_QUALITY_TIERS, LOCAL_AI_TASK_CLASSES };

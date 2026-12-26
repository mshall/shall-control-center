// P0 WAVE A G1 — W876: authoritative app.js composition for local-AI runtime
// admission (the W873 coordinator/gate, previously dormant until this wiring).
//
// This module owns the pieces that must NOT live inside the pure coordinator
// (apps/local-runtime/src/localAIRuntimeAdmission.js) or the worker seam:
//
//   1. Strictly validated, server-owned TRUSTED qualification evidence
//      (`localAIQualityEvidence` app option: object or JSON file path). No
//      model is ever qualified by name, by the model registry score table, by
//      the w870 single-sample evidence file or by any request-derived value.
//      Absent / invalid / untrusted evidence qualifies nothing, so the
//      coordinator fails closed with `model_qualification_unknown`.
//   2. A server-owned run classifier (`classifyRun(run)`) mapping ONLY real
//      persisted run / capacity fields to the W873 closed task-class
//      vocabulary. Provider CLI / non-local routes are classified null; an
//      unknown local mode is returned with an invalid task class so the
//      coordinator blocks it (`local_ai_request_invalid`).
//   3. Real host telemetry mapping from the host facts already available to
//      the runtime (v7LiveHostFacts / hostResourceFacts / sampleResources):
//      architecture, total/available memory, CPU count, 1m load average,
//      thermal state, AC/battery power and (only when host facts really carry
//      them) CI running/pending counts. `observedAt` is stamped from the
//      injected clock at each snapshot read. Kiorly is NEVER inspected through
//      any process, file, port or API here; a device-a snapshot therefore
//      omits `kiorly` and the policy fails closed with
//      `defer_unknown_telemetry` (detail missing_telemetry:kiorly). A strictly
//      server-owned `localAITelemetry` override may supply a real telemetry
//      snapshot (including Kiorly state from an authorised collector) for
//      tests/operators; it is never request-derived.
//   4. A per-call lease fence sharing the SAME process-local coordinator and
//      the SAME attempt-scoped request id as the claim-time goalPromptWorker
//      gate (`local-ai-prompt:<runId>:attempt-<n>`). When the claim gate
//      already admitted the attempt, the fence re-acquires the same request id
//      (an idempotent `lease_replayed`, never a second slot). Only when the
//      claim-time classifier cannot know the destination/model (a first
//      execute/autonomous attempt routed at run time) or on a chat candidate
//      fallback does the fence open its own call-scoped request id and then
//      owns the completion/release.
//
// No network, no Kiorly contact, no model call, no timer and no ambient clock
// are introduced here. All state is the existing process-local coordinator
// state; nothing is persisted or logged beyond bounded prompt steps written by
// app.js.

import { readFileSync, statSync } from 'node:fs';
import {
  createLocalAIRuntimeAdmission,
  createLocalAIRuntimeAdmissionGate,
  resolveLocalAIRuntimeAdmissionMode,
} from './localAIRuntimeAdmission.js';
import { LOCAL_MODEL_CONCURRENCY_TASK_CLASSES } from '../../../packages/shall-product/src/localModelConcurrencyPolicy.js';

export const LOCAL_AI_QUALITY_EVIDENCE_SCHEMA = 'shall.localAIQualityEvidence.v1';
export const LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES = 256 * 1024;
export const LOCAL_AI_QUALITY_TIERS = Object.freeze(['low', 'standard', 'high']);
export const LOCAL_AI_TASK_CLASSES = LOCAL_MODEL_CONCURRENCY_TASK_CLASSES;

/**
 * Persisted run-field -> W873 task-class mapping for the read-only local chat
 * route. The conversational branch answers without tools and without creating a
 * work item; these are routing classes, NOT a quality claim (trusted evidence
 * for the exact class + tier is still required by the coordinator):
 *   ask    -> repo_summary   read-only conversational Q&A / repo understanding
 *   plan   -> docs_prep      advisory text planning / notes (lowest tier)
 *   review -> review_prep    conversational review analysis
 * Any other local mode is unknown and fails closed.
 */
export const LOCAL_AI_TASK_CLASS_BY_CONVERSATIONAL_MODE = Object.freeze({
  ask: 'repo_summary',
  plan: 'docs_prep',
  review: 'review_prep',
});

/** The controlled local coding agent writes code and verifies it -> codegen. */
export const LOCAL_AI_CODING_TASK_CLASS = 'codegen';

export class LocalAIQualityEvidenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalAIQualityEvidenceError';
    this.code = code;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isPositiveFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function invalidEvidence(detail) {
  return new LocalAIQualityEvidenceError('local_ai_quality/invalid', `localAIQualityEvidence: ${detail}`);
}

// ---------------------------------------------------------------------------
// 1. Trusted qualification evidence (G2 bridge; strict, opt-in, server-owned)
// ---------------------------------------------------------------------------

const EVIDENCE_TOP_KEYS = new Set(['schema', 'trusted', 'issuer', 'recordedAt', 'models']);
const EVIDENCE_MODEL_KEYS = new Set([
  'id', 'digest', 'weightsBytes', 'contextTokensPerSlot', 'measuredParallelism',
  'qualifiedTaskClasses', 'qualifiedQualityTiers', 'evidenceRef', 'recordedAt',
]);
const MEASURED_PARALLELISM_KEYS = new Set(['maxConcurrent', 'testedLevels', 'deviceId', 'modelId', 'contextTokensPerSlot']);
const DIGEST_RE = /^(?:sha256:)?[0-9a-f]{64}$/;
const TASK_CLASS_SET = new Set(LOCAL_AI_TASK_CLASSES);
const TIER_SET = new Set(LOCAL_AI_QUALITY_TIERS);

function validateUniqueStringList(raw, { field, allowed, label, index }) {
  if (!Array.isArray(raw) || raw.length === 0) throw invalidEvidence(`models[${index}].${field} must be a non-empty array`);
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string' || !allowed.has(item)) throw invalidEvidence(`models[${index}].${field} contains unknown value ${JSON.stringify(item)}`);
    if (seen.has(item)) throw invalidEvidence(`models[${index}].${field} contains duplicate value ${item}`);
    seen.add(item);
  }
  return [...seen];
}

function validateMeasuredParallelism(raw, index) {
  if (raw === undefined || raw === null) return undefined;
  if (isPositiveInteger(raw) && raw <= 4) return raw;
  if (!isRecord(raw)) throw invalidEvidence(`models[${index}].measuredParallelism must be an integer 1..4 or an object`);
  for (const key of Object.keys(raw)) {
    if (!MEASURED_PARALLELISM_KEYS.has(key)) throw invalidEvidence(`models[${index}].measuredParallelism has unknown field ${key}`);
  }
  const out = {};
  if (raw.maxConcurrent !== undefined) {
    if (!isPositiveInteger(raw.maxConcurrent) || raw.maxConcurrent > 4) throw invalidEvidence(`models[${index}].measuredParallelism.maxConcurrent must be an integer 1..4`);
    out.maxConcurrent = raw.maxConcurrent;
  }
  if (raw.testedLevels !== undefined) {
    if (!Array.isArray(raw.testedLevels) || raw.testedLevels.length === 0
      || !raw.testedLevels.every((v) => isPositiveInteger(v) && v <= 4)) {
      throw invalidEvidence(`models[${index}].measuredParallelism.testedLevels must be a non-empty array of integers 1..4`);
    }
    out.testedLevels = [...raw.testedLevels];
  }
  for (const key of ['deviceId', 'modelId']) {
    if (raw[key] !== undefined) {
      if (!isNonEmptyString(raw[key]) || raw[key].length > 200) throw invalidEvidence(`models[${index}].measuredParallelism.${key} must be a non-empty string`);
      out[key] = raw[key];
    }
  }
  if (raw.contextTokensPerSlot !== undefined) {
    if (!isPositiveInteger(raw.contextTokensPerSlot)) throw invalidEvidence(`models[${index}].measuredParallelism.contextTokensPerSlot must be a positive integer`);
    out.contextTokensPerSlot = raw.contextTokensPerSlot;
  }
  if (Object.keys(out).length === 0) throw invalidEvidence(`models[${index}].measuredParallelism must not be empty`);
  return out;
}

/**
 * Strictly validate the trusted evidence envelope. Throws
 * LocalAIQualityEvidenceError on any missing trust marker, unknown field,
 * malformed model identity/metadata or unqualified class/tier vocabulary.
 * Returns a Map keyed by the exact local model identifier:
 *   id -> { model: <coordinator descriptor>, report: <compact trusted report> }
 */
export function normalizeLocalAIQualityEvidence(raw) {
  if (!isRecord(raw)) throw invalidEvidence('must be a JSON object');
  for (const key of Object.keys(raw)) {
    if (!EVIDENCE_TOP_KEYS.has(key)) throw invalidEvidence(`unknown top-level field ${key}`);
  }
  if (raw.schema !== LOCAL_AI_QUALITY_EVIDENCE_SCHEMA) {
    throw invalidEvidence(`schema must be ${LOCAL_AI_QUALITY_EVIDENCE_SCHEMA}`);
  }
  if (raw.trusted !== true) throw invalidEvidence('trusted must be exactly true (the trust marker)');
  if (raw.issuer !== undefined && (typeof raw.issuer !== 'string' || raw.issuer.trim() === '' || raw.issuer.length > 200)) {
    throw invalidEvidence('issuer must be a non-empty string (<= 200 chars) when supplied');
  }
  if (raw.recordedAt !== undefined && !(isNonNegativeFinite(raw.recordedAt) || (typeof raw.recordedAt === 'string' && raw.recordedAt.trim() !== ''))) {
    throw invalidEvidence('recordedAt must be an ISO timestamp string or epoch-ms number when supplied');
  }
  if (!Array.isArray(raw.models) || raw.models.length === 0 || raw.models.length > 64) {
    throw invalidEvidence('models must be a non-empty array (<= 64 entries)');
  }
  const models = new Map();
  raw.models.forEach((entry, index) => {
    if (!isRecord(entry)) throw invalidEvidence(`models[${index}] must be an object`);
    for (const key of Object.keys(entry)) {
      if (!EVIDENCE_MODEL_KEYS.has(key)) throw invalidEvidence(`models[${index}] has unknown field ${key}`);
    }
    if (!isNonEmptyString(entry.id) || entry.id.length > 200) throw invalidEvidence(`models[${index}].id must be a non-empty string (<= 200 chars)`);
    const id = entry.id.trim();
    if (models.has(id)) throw invalidEvidence(`models[${index}].id duplicates ${id}`);
    if (typeof entry.digest !== 'string' || !DIGEST_RE.test(entry.digest)) {
      throw invalidEvidence(`models[${index}].digest must be a 64-hex sha256 digest (optionally prefixed sha256:)`);
    }
    if (!isPositiveInteger(entry.weightsBytes) || !Number.isSafeInteger(entry.weightsBytes)) {
      throw invalidEvidence(`models[${index}].weightsBytes must be a positive safe integer`);
    }
    if (!isPositiveInteger(entry.contextTokensPerSlot) || !Number.isSafeInteger(entry.contextTokensPerSlot)) {
      throw invalidEvidence(`models[${index}].contextTokensPerSlot must be a positive safe integer`);
    }
    const measuredParallelism = validateMeasuredParallelism(entry.measuredParallelism, index);
    const qualifiedTaskClasses = validateUniqueStringList(entry.qualifiedTaskClasses, {
      field: 'qualifiedTaskClasses', allowed: TASK_CLASS_SET, label: 'task class', index,
    });
    const qualifiedQualityTiers = validateUniqueStringList(entry.qualifiedQualityTiers, {
      field: 'qualifiedQualityTiers', allowed: TIER_SET, label: 'tier', index,
    });
    for (const key of ['evidenceRef', 'recordedAt']) {
      if (entry[key] !== undefined && (typeof entry[key] !== 'string' || entry[key].length > 400)) {
        throw invalidEvidence(`models[${index}].${key} must be a string (<= 400 chars) when supplied`);
      }
    }
    const model = {
      id,
      digest: entry.digest,
      weightsBytes: entry.weightsBytes,
      contextTokensPerSlot: entry.contextTokensPerSlot,
      ...(measuredParallelism !== undefined ? { measuredParallelism } : {}),
    };
    const report = Object.freeze({
      trusted: true,
      modelId: id,
      modelDigest: entry.digest,
      qualifiedTaskClasses: Object.freeze(qualifiedTaskClasses.slice()),
      qualifiedQualityTiers: Object.freeze(qualifiedQualityTiers.slice()),
    });
    models.set(id, Object.freeze({ model: Object.freeze(model), report }));
  });
  return models;
}

/**
 * Load + validate `localAIQualityEvidence` (plain object or path to a JSON
 * file owned by the server/operator). NEVER throws: an absent option returns
 * `{ configured:false, trusted:false, models: empty }`; an invalid/untrusted
 * option returns `{ configured:true, trusted:false, models: empty, error }`.
 * Either way the gate qualifies nothing and fails closed.
 */
export function loadLocalAIQualityEvidence(input, { readFile = readFileSync, stat = statSync } = {}) {
  const empty = (configured, error = null) => Object.freeze({
    configured, trusted: false, models: new Map(), modelIds: Object.freeze([]), error,
  });
  if (input === undefined || input === null) return empty(false);
  try {
    let raw = input;
    if (typeof input === 'string') {
      const path = input.trim();
      if (!path) throw new LocalAIQualityEvidenceError('local_ai_quality/invalid_path', 'localAIQualityEvidence path is empty');
      let st;
      try {
        st = typeof stat === 'function' ? stat(path) : statSync(path);
      } catch (error) {
        throw new LocalAIQualityEvidenceError('local_ai_quality/path_unreadable', `localAIQualityEvidence path is not readable: ${String(error?.code ?? 'unreadable')}`);
      }
      if (!st || typeof st.isFile !== 'function' || !st.isFile()) {
        throw new LocalAIQualityEvidenceError('local_ai_quality/invalid_path', 'localAIQualityEvidence path must be a regular file');
      }
      if (Number(st.size) > LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES) {
        throw new LocalAIQualityEvidenceError('local_ai_quality/too_large', `localAIQualityEvidence file exceeds ${LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES} bytes`);
      }
      const text = readFile(path, 'utf8');
      try { raw = JSON.parse(String(text)); } catch {
        throw new LocalAIQualityEvidenceError('local_ai_quality/invalid_json', 'localAIQualityEvidence file is not valid JSON');
      }
    } else if (!isRecord(input)) {
      throw invalidEvidence('must be a plain object or a path to a JSON file');
    }
    const models = normalizeLocalAIQualityEvidence(raw);
    return Object.freeze({
      configured: true, trusted: true, models, modelIds: Object.freeze([...models.keys()]), error: null,
    });
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'local_ai_quality/invalid';
    return empty(true, Object.freeze({ code, message: String(error?.message ?? error).slice(0, 300) }));
  }
}

// ---------------------------------------------------------------------------
// 2. Server-owned local-run classifier (real run/capacity fields only)
// ---------------------------------------------------------------------------

function parseCapacity(run) {
  try {
    const parsed = JSON.parse(run?.capacity_json ?? 'null');
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

function modelRowById(db, id) {
  if (!db || typeof db.prepare !== 'function' || typeof id !== 'string' || !id) return null;
  try {
    return db.prepare('SELECT id, identifier, source FROM models WHERE id = ?').get(id) ?? null;
  } catch {
    return null;
  }
}

function modelIdentifierIsLocal(db, identifier) {
  if (!db || typeof db.prepare !== 'function' || !isNonEmptyString(identifier)) return false;
  try {
    return Boolean(db.prepare("SELECT 1 AS present FROM models WHERE identifier = ? AND source = 'ollama'").get(identifier.trim()));
  } catch {
    return false;
  }
}

/**
 * Create the server-owned classifier consumed by the W873 gate
 * (`requestForRun(run)` -> `{ taskClass, modelId? } | null`).
 *
 * Classification is derived ONLY from persisted run fields:
 *   - `run.mode`
 *   - `run.requested_model_id` -> models.source/identifier (DB lookup)
 *   - `run.capacity_json` (type / model identifier, written by the runtime)
 * and, for review prompts, the server-side lifecycle link bookkeeping.
 * Prompt text, title, metadata, requested_role and model scores are never
 * consulted.
 *
 * Return contract:
 *   null                              -> not a local-model run (provider CLI,
 *                                        deterministic lifecycle review, or an
 *                                        execute/autonomous route whose
 *                                        destination is only decided at call
 *                                        time; the per-call fence enforces it)
 *   { taskClass, modelId? }           -> local-model run, admitted by the gate
 *   { taskClass: '', modelId? }       -> local route with an unknown mode; the
 *                                        coordinator blocks it
 *                                        (`local_ai_request_invalid`), fail closed
 */
export function createLocalAIRunClassifier({ db = null, deterministicReview = null } = {}) {
  const isDeterministicReview = typeof deterministicReview === 'function' ? deterministicReview : () => false;
  return function classifyLocalAIRun(run) {
    if (!isRecord(run)) return null;
    const mode = typeof run.mode === 'string' ? run.mode.trim().toLowerCase() : '';
    const capacity = parseCapacity(run);

    // Explicit non-local persisted route -> never gated by local admission.
    if (capacity && capacity.type === 'provider_cli') return null;

    if (mode === 'execute' || mode === 'autonomous') {
      // 1. Explicit owner model selection: only an Ollama row is local.
      const requestedId = firstNonEmptyString(run.requested_model_id);
      if (requestedId !== null) {
        const row = modelRowById(db, requestedId);
        if (row && row.source === 'ollama' && isNonEmptyString(row.identifier)) {
          return { taskClass: LOCAL_AI_CODING_TASK_CLASS, modelId: row.identifier.trim() };
        }
        // A non-ollama / unknown requested row is not proof of local inference.
      }
      // 2. A persisted local routing decision (previous attempt / resumed run).
      if (capacity && capacity.type === 'local_model') {
        const modelId = firstNonEmptyString(capacity.identifier, capacity.modelIdentifier);
        return { taskClass: LOCAL_AI_CODING_TASK_CLASS, ...(modelId !== null ? { modelId } : {}) };
      }
      // 3. A persisted identifier that really names an installed Ollama model.
      if (capacity) {
        for (const candidate of [capacity.identifier, capacity.modelIdentifier]) {
          if (modelIdentifierIsLocal(db, candidate)) {
            return { taskClass: LOCAL_AI_CODING_TASK_CLASS, modelId: candidate.trim() };
          }
        }
      }
      // 4. First attempt without a persisted route: destination (local coding
      //    pending admission vs provider CLI) is decided inside runPromptRun;
      //    leave it to the per-call fence rather than guessing (a guess would
      //    block unaffected provider runs or let local codegen bypass).
      return null;
    }

    // Review mode bound to a real lifecycle run: deterministic evidence
    // verification (git/artifact hashes, test receipts), no model call.
    if (mode === 'review') {
      let deterministic = false;
      try { deterministic = Boolean(isDeterministicReview(run)); } catch { deterministic = false; }
      if (deterministic) return null;
    }

    // Conversational modes always answer through the local Ollama chat path in
    // this runtime (there is no metered/remote chat fallback).
    const modelId = capacity
      ? firstNonEmptyString(capacity.modelIdentifier, capacity.identifier)
      : null;
    let resolvedModelId = modelId;
    if (resolvedModelId === null) {
      const requestedId = firstNonEmptyString(run.requested_model_id);
      if (requestedId !== null) {
        const row = modelRowById(db, requestedId);
        if (row && isNonEmptyString(row.identifier) && row.source === 'ollama') resolvedModelId = row.identifier.trim();
      }
    }
    const taskClass = Object.prototype.hasOwnProperty.call(LOCAL_AI_TASK_CLASS_BY_CONVERSATIONAL_MODE, mode)
      ? LOCAL_AI_TASK_CLASS_BY_CONVERSATIONAL_MODE[mode]
      : '';
    return { taskClass, ...(resolvedModelId !== null ? { modelId: resolvedModelId } : {}) };
  };
}

// ---------------------------------------------------------------------------
// 3. Real local telemetry mapping (host facts; never Kiorly, never network)
// ---------------------------------------------------------------------------

const THERMAL_STATES = Object.freeze(['nominal', 'fair', 'serious', 'critical']);

function normalizeArchitecture(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'arm64' || v === 'aarch64') return 'arm64';
  if (v === 'x64' || v === 'x86_64' || v === 'amd64') return 'x64';
  return null;
}

function architectureFromHostFacts(facts, nodeArch) {
  const host = isRecord(facts?.host) ? facts.host : {};
  const explicit = normalizeArchitecture(host.architecture ?? host.arch);
  if (explicit !== null) return explicit;
  if (typeof host.os === 'string') {
    const tokens = host.os.trim().toLowerCase().split(/\s+/);
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
      const candidate = normalizeArchitecture(tokens[i]);
      if (candidate !== null) return candidate;
    }
  }
  return normalizeArchitecture(nodeArch);
}

/** W873 device profiles are architecture-bound: arm64 -> device-a, x64 -> device-b. */
export function localAIDeviceIdForArchitecture(architecture) {
  if (architecture === 'arm64') return 'device-a';
  if (architecture === 'x64') return 'device-b';
  return 'local-unknown';
}

/**
 * Map the facts already available from the runtime's bounded read-only host
 * probe (v7LiveHostFacts = sampleResources + createHostResourceFacts) to the
 * W873 telemetry contract. Missing facts are OMITTED (never defaulted or
 * guessed) so the policy fails closed with `defer_unknown_telemetry`.
 *
 * Deliberately absent:
 *   - `kiorly`: this builder never reads Kiorly state through any channel. On
 *     device-a the policy requires kiorly telemetry, so the result defers with
 *     detail `missing_telemetry:kiorly`. Only a trusted server-owned
 *     `localAITelemetry` override may supply a real Kiorly observation.
 *   - `ci` unless the supplied host facts really carry integer running/pending
 *     counts (the stock macOS probe does not); device-b therefore defers
 *     until a real CI collector feeds counts.
 */
export function buildLocalAITelemetryFromHostFacts({ now = null, facts = null, nodeArch = process.arch } = {}) {
  const source = isRecord(facts) ? facts : {};
  const snapshot = {};
  if (typeof now === 'number' && Number.isFinite(now)) snapshot.observedAt = now;
  const architecture = architectureFromHostFacts(source, nodeArch);
  if (architecture !== null) snapshot.architecture = architecture;
  snapshot.id = localAIDeviceIdForArchitecture(architecture);
  if (isPositiveFinite(source.totalMemoryBytes)) snapshot.totalMemoryBytes = source.totalMemoryBytes;
  if (isNonNegativeFinite(source.availableMemoryBytes)) snapshot.availableMemoryBytes = source.availableMemoryBytes;
  if (isPositiveInteger(source.cpuCount)) snapshot.cpuCount = source.cpuCount;
  if (isNonNegativeFinite(source.loadAverage1m)) snapshot.loadAverage1m = source.loadAverage1m;
  if (typeof source.thermal === 'string') {
    const thermal = source.thermal.trim().toLowerCase();
    if (THERMAL_STATES.includes(thermal)) snapshot.thermal = thermal;
  }
  // Power: host probe returns { onAc, source, lowPowerMode? }; the policy reads
  // power.source or power.onAc. A missing/battery-unknown value stays omitted.
  let powerSource = null;
  if (isRecord(source.power)) {
    if (source.power.onAc === true) powerSource = 'ac';
    else if (source.power.onAc === false) powerSource = 'battery';
    else if (source.power.source === 'ac' || source.power.source === 'battery') powerSource = source.power.source;
  }
  if (powerSource !== null) snapshot.power = { onAc: powerSource === 'ac', source: powerSource };
  let batteryPercent = null;
  if (isRecord(source.battery) && isNonNegativeFinite(source.battery.percent) && source.battery.percent <= 100) batteryPercent = source.battery.percent;
  else if (isRecord(source.power) && isNonNegativeFinite(source.power.batteryPercent) && source.power.batteryPercent <= 100) batteryPercent = source.power.batteryPercent;
  if (batteryPercent !== null) snapshot.batteryPercent = batteryPercent;
  // CI counts: only real integer counts already present in the trusted host
  // facts feed (tests/ops collector); never inferred from prompts or swarm.
  if (isRecord(source.ci) && isNonNegativeInteger(source.ci.running) && isNonNegativeInteger(source.ci.pending)) {
    snapshot.ci = { running: source.ci.running, pending: source.ci.pending };
  }
  // Never derived: snapshot.kiorly. See the note above.
  return snapshot;
}

/**
 * Build the telemetrySnapshot function handed to the W873 coordinator. It is
 * called on every acquire/renew/complete/cancel/release tick, so each snapshot
 * is rebuilt and `observedAt` is the injected clock value for that tick.
 * `override` is a strictly server-owned option (`localAITelemetry`): a
 * function `({now}) => snapshot` or a snapshot object, passed through
 * untouched (it must carry its own observedAt to be accepted).
 */
export function createLocalAITelemetrySource({
  now = null, hostFacts = null, override = null, nodeArch = process.arch,
} = {}) {
  const clockValue = (argNow) => {
    if (typeof argNow === 'number' && Number.isFinite(argNow)) return argNow;
    try {
      const v = typeof now === 'function' ? now() : now;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  };
  return function localAITelemetrySnapshot(args = {}) {
    const at = clockValue(isRecord(args) ? args.now : null);
    if (override !== null && override !== undefined) {
      return typeof override === 'function' ? override({ now: at }) : override;
    }
    let facts = null;
    if (typeof hostFacts === 'function') {
      try { facts = hostFacts({ now: at }); } catch { facts = null; }
    } else if (isRecord(hostFacts)) {
      facts = hostFacts;
    }
    return buildLocalAITelemetryFromHostFacts({ now: at, facts, nodeArch });
  };
}

// ---------------------------------------------------------------------------
// 4. Per-call lease fence (shares the claim gate's coordinator + request id)
// ---------------------------------------------------------------------------

/**
 * One fence per runPromptRun attempt. `classifyRun` is the SAME server-owned
 * classifier the claim gate uses, so the fence can tell whether the claim
 * gate already holds the attempt's lease.
 *
 * Handles returned by open()/guard() describe the live fenced lease:
 *   { runId, taskClass, modelId, lease, owned, reused, lastRenewedAt }
 * `owned === false` means the claim-time goalPromptWorker gate owns the lease:
 * the fence only replays/renews it and never completes it (the worker's
 * finally releases it with the true outcome). `owned === true` means this
 * call-scoped request is completed/released here.
 */
export function createLocalAIRunCallFence({
  admission, run, classifyRun = null, now = null,
} = {}) {
  if (!admission || typeof admission.acquire !== 'function') return null;
  const runId = isNonEmptyString(run?.id) ? run.id : 'run';
  const attempt = Number(run?.attempts ?? 0) || 0;
  const promptRunId = `local-ai-prompt:${runId}:attempt-${attempt}`;
  let claimRequest = null;
  let classifyError = null;
  if (classifyRun !== null) {
    try {
      const classified = classifyRun(run);
      if (classified !== null && classified !== undefined) {
        if (isRecord(classified)) claimRequest = classified;
        else classifyError = 'invalid_classification';
      }
    } catch (error) {
      classifyError = String(error?.code ?? error?.message ?? 'classifier_error').slice(0, 120);
    }
  }
  let sequence = 0;
  const clockValue = () => {
    try {
      const v = typeof now === 'function' ? now() : now;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    } catch { return null; }
  };
  const decisionAt = (decision) => (typeof decision?.at === 'number' && Number.isFinite(decision.at) ? decision.at : clockValue());
  const admissionErrorDecision = (detail) => Object.freeze({
    decision: 'blocked', allowed: false, reasonCode: 'local_ai_admission_error', detail, terminal: true, lease: null,
  });
  // A pestering waiter must never outlive the attempt that opened it: when a
  // per-call request is refused/queued and this attempt ends, cancel the
  // pending (never leased) request so it cannot be auto-started later as a
  // ghost lease. onlyIfUnleased:true guarantees a live lease is never touched.
  const cancelPending = (requestRunId, reason) => {
    if (typeof admission.cancel !== 'function') return null;
    try {
      return admission.cancel({ runId: requestRunId, onlyIfUnleased: true, reason });
    } catch {
      return null;
    }
  };

  return Object.freeze({
    promptRunId,
    attempt,
    get claimRequest() { return claimRequest; },
    get classifyError() { return classifyError; },

    open({ taskClass, modelId } = {}) {
      if (classifyError !== null) {
        return { ok: false, decision: admissionErrorDecision(`classifier_error:${classifyError}`) };
      }
      const tc = typeof taskClass === 'string' ? taskClass : '';
      const mid = typeof modelId === 'string' && modelId.trim() !== '' ? modelId.trim() : null;
      const reuse = claimRequest !== null && mid !== null
        && claimRequest.taskClass === tc && claimRequest.modelId === mid;
      sequence += 1;
      const requestRunId = reuse ? promptRunId : `local-ai-call:${runId}:attempt-${attempt}:${sequence}`;
      const request = { runId: requestRunId, taskClass: tc, ...(mid !== null ? { modelId: mid } : {}) };
      let decision;
      try { decision = admission.acquire(request); } catch (error) {
        decision = admissionErrorDecision(`acquire_error:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`);
      }
      if (!decision || decision.decision !== 'allowed' || !decision.lease) {
        const failed = decision ?? admissionErrorDecision('acquire_returned_nothing');
        if (failed.decision === 'queued' || failed.decision === 'deferred') {
          cancelPending(requestRunId, 'per-call-dispatch-deferred');
        }
        return { ok: false, decision: failed, requestRunId };
      }
      return {
        ok: true,
        decision,
        handle: {
          runId: requestRunId, taskClass: tc, modelId: mid,
          lease: decision.lease, owned: !reuse, reused: reuse,
          lastRenewedAt: decisionAt(decision),
        },
      };
    },

    /**
     * Called immediately before each actual model call (and at the first turn
     * for a multi-turn coding run). Re-acquires the SAME request id: a live
     * lease is an idempotent replay (no second slot), an expired one is
     * reacquired with a new fencing attempt, and a closed gate refuses with the
     * gate's own reason. When the clock has advanced since the last grant the
     * lease is also renewed (a renewal at the identical instant is correctly
     * rejected as not extending, so it is skipped).
     */
    guard(handle) {
      if (!isRecord(handle) || !isRecord(handle.lease)) {
        return { ok: false, decision: admissionErrorDecision('lease_handle_missing') };
      }
      const request = {
        runId: handle.runId, taskClass: handle.taskClass,
        ...(handle.modelId !== null && handle.modelId !== undefined ? { modelId: handle.modelId } : {}),
      };
      let acquired;
      try { acquired = admission.acquire(request); } catch (error) {
        acquired = admissionErrorDecision(`acquire_error:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`);
      }
      if (!acquired || acquired.decision !== 'allowed' || !acquired.lease) {
        cancelPending(handle.runId, 'per-call-admission-refused');
        return { ok: false, decision: acquired ?? admissionErrorDecision('acquire_returned_nothing') };
      }
      handle.lease = acquired.lease;
      let outcome = acquired;
      const nowMs = clockValue();
      const last = typeof handle.lastRenewedAt === 'number' && Number.isFinite(handle.lastRenewedAt) ? handle.lastRenewedAt : null;
      if (nowMs !== null && (last === null || nowMs > last)) {
        let renewed;
        try {
          renewed = admission.renew({
            runId: handle.runId, leaseId: handle.lease.leaseId,
            fencingToken: handle.lease.fencingToken, attempt: handle.lease.attempt,
          });
        } catch (error) {
          renewed = admissionErrorDecision(`renew_error:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`);
        }
        if (renewed && renewed.decision === 'allowed' && renewed.lease) {
          handle.lease = renewed.lease;
          handle.lastRenewedAt = nowMs;
          outcome = renewed;
        } else {
          cancelPending(handle.runId, 'per-call-renewal-refused');
          return { ok: false, decision: renewed ?? admissionErrorDecision('renew_returned_nothing') };
        }
      }
      return { ok: true, decision: outcome, handle };
    },

    /**
     * Finish a lease opened by this fence. Returns null (and does nothing) for
     * a claim-owned lease: goalPromptWorker completes/releases it with the
     * real worker outcome. A stale/expired/refused completion is returned as a
     * blocked decision and never treated as released.
     */
    settle(handle, outcome = 'succeeded', reason = 'model-call-finished') {
      if (!isRecord(handle) || handle.owned !== true || !isRecord(handle.lease)) return null;
      const credentials = {
        runId: handle.runId, leaseId: handle.lease.leaseId,
        fencingToken: handle.lease.fencingToken, attempt: handle.lease.attempt,
      };
      try {
        const settled = outcome === 'succeeded'
          ? admission.complete({ ...credentials, outcome: 'succeeded' })
          : admission.release({ ...credentials, outcome: outcome === 'cancelled' ? 'cancelled' : 'failed', reason });
        // A refused completion/release must not leave a waiting ghost entry
        // behind: drop it only when it is not leased (a live holder is never
        // touched; a refused stale token leaves the new holder's lease alone).
        if (!settled || settled.decision !== 'allowed') cancelPending(handle.runId, 'per-call-settle-refused');
        return settled;
      } catch (error) {
        cancelPending(handle.runId, 'per-call-settle-error');
        return admissionErrorDecision(`settle_error:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`);
      }
    },

    /**
     * Chat candidate fallback: the claim-time lease was granted for the first
     * candidate's model. Before trying a different model, release that claim
     * lease as failed so the slot is free for the fallback candidate's own
     * call-scoped lease. Only valid for a reused (claim-owned) handle.
     */
    abandonReused(handle, reason = 'chat-candidate-fallback') {
      if (!isRecord(handle) || handle.reused !== true || !isRecord(handle.lease)) return null;
      try {
        return admission.release({
          runId: handle.runId, leaseId: handle.lease.leaseId,
          fencingToken: handle.lease.fencingToken, attempt: handle.lease.attempt,
          outcome: 'failed', reason,
        });
      } catch (error) {
        return admissionErrorDecision(`release_error:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`);
      }
    },
  });
}

// ---------------------------------------------------------------------------
// 5. Composition root helper used by app.js
// ---------------------------------------------------------------------------

const ADMISSION_OPTION_KEYS = Object.freeze([
  'slots', 'leaseTtlMs', 'maxLeaseTtlMs', 'maxAttempts', 'retryAfterMs', 'defaultOwner', 'policy',
]);

/**
 * Compose the W873 coordinator + gate with the app's real clock/telemetry and
 * the trusted evidence above. `mode` defaults to the W873 env/default
 * (`governed`); `off` is the explicit compat opt-out (no gate, no fence).
 */
export function createLocalAIRuntimeInjection({
  now, db = null, mode = undefined, qualityEvidence = null, telemetryOverride = null,
  hostFacts = null, admissionOptions = null, deferRetry = null, deterministicReview = null,
  nodeArch = process.arch, qualityLoader = loadLocalAIQualityEvidence,
} = {}) {
  const resolvedMode = resolveLocalAIRuntimeAdmissionMode(mode);
  const quality = (typeof qualityLoader === 'function' ? qualityLoader : loadLocalAIQualityEvidence)(qualityEvidence);
  const telemetrySnapshot = createLocalAITelemetrySource({
    now, hostFacts, override: telemetryOverride, nodeArch,
  });
  const models = quality.models instanceof Map ? quality.models : new Map();

  // Model metadata + qualification come ONLY from the trusted evidence:
  //  - a model with trusted evidence -> its validated descriptor + compact report;
  //  - any other requested local model id -> descriptor without a digest, so the
  //    coordinator's quality gate fails closed with model_qualification_unknown
  //    (detail model_digest_unknown / no_trusted_quality_report);
  //  - no model id at all -> null -> blocked model_memory_metadata_unknown
  //    (detail model_not_configured). No default model is guessed.
  const modelResolver = (request) => {
    const id = typeof request?.modelId === 'string' && request.modelId.trim() !== '' ? request.modelId.trim() : null;
    if (id === null) return null;
    const entry = models.get(id);
    if (entry) return { ...entry.model };
    return { id };
  };
  const qualitySource = ({ model, now } = {}) => {
    const id = typeof model?.id === 'string' ? model.id : null;
    const entry = id !== null ? models.get(id) : null;
    // W889 G2: canonical persisted evidence carries a ledger-derived expiry.
    // Once it is stale at the injected clock it qualifies nothing (fail closed);
    // explicit W876 fixtures have no expiresAt and keep their existing semantics.
    if (entry && typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt)
        && typeof now === 'number' && Number.isFinite(now) && now > entry.expiresAt) {
      return null;
    }
    return entry ? entry.report : null;
  };
  const extra = {};
  if (isRecord(admissionOptions)) {
    for (const key of ADMISSION_OPTION_KEYS) {
      if (admissionOptions[key] !== undefined && admissionOptions[key] !== null) extra[key] = admissionOptions[key];
    }
  }
  const admission = createLocalAIRuntimeAdmission({
    ...extra,
    now,
    telemetrySnapshot,
    modelResolver,
    qualitySource,
  });
  const classifier = createLocalAIRunClassifier({ db, deterministicReview });
  const gate = resolvedMode === 'governed'
    ? createLocalAIRuntimeAdmissionGate({
      admission,
      mode: 'governed',
      classifyRun: classifier,
      deferRetry: typeof deferRetry === 'function' ? deferRetry : null,
    })
    : null;
  const qualitySummary = {
    configured: quality.configured === true,
    trusted: quality.trusted === true,
    modelIds: Object.freeze([...(quality.modelIds ?? [])]),
    error: quality.error ?? null,
    // W889 G2 additive diagnostics (only present when the loader supplies them).
    ...(typeof quality.source === 'string' ? { source: quality.source } : {}),
    ...(typeof quality.path === 'string' || quality.path === null ? { path: quality.path ?? null } : {}),
    ...(typeof quality.status === 'string' ? { status: quality.status } : {}),
    ...(quality.present === true ? { present: true } : {}),
    ...(typeof quality.issuer === 'string' ? { issuer: quality.issuer } : {}),
    ...(typeof quality.recordedAt === 'string' || typeof quality.recordedAt === 'number' ? { recordedAt: quality.recordedAt } : {}),
    ...(quality.ledgerUsed === true ? { ledgerUsed: true } : {}),
  };
  return Object.freeze({
    mode: resolvedMode,
    admission,
    gate,
    classifier,
    quality: Object.freeze(qualitySummary),
    telemetrySnapshot,
    createRunFence(run) {
      if (resolvedMode !== 'governed' || gate === null) return null;
      return createLocalAIRunCallFence({ admission, run, classifyRun: classifier, now });
    },
  });
}

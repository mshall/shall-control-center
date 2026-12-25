/**
 * P0-LOCAL-MERGE-TRAINS — pure deterministic local merge-train planner.
 *
 * A "local merge train" batches a small, ordered run of already reviewed and
 * eligible candidates onto one target tip, validates the *composed* train
 * candidate once (real git + Local CI evidence + the w781 merge gate) and only
 * then fast-forwards the target. This module is only the pure planning half:
 *
 *   - no filesystem, git, network, process, timer, randomness or clock access;
 *   - identical inputs always produce byte-identical plans (IDs included);
 *   - inputs are never mutated and returned plans are deeply frozen;
 *   - it never merges, never reads evidence and never trusts a candidate's
 *     narrative fields: the queue-level `reviewed` / `gateDecision` /
 *     `satisfiedEvidence` flags are claims from the caller's admission state.
 *     The real orchestrator (`apps/local-runtime/src/localMergeTrainGit.js`)
 *     re-runs CI and the w781 Local CI gate against the exact composed
 *     candidate commit, tree, base and live target tip before any merge.
 *
 * What the planner guarantees:
 *   - deterministic priority + dependency topological order;
 *   - only explicitly eligible, reviewed, gate-passed candidates are selected;
 *   - unmet dependencies are deferred (never silently pulled in or reordered);
 *   - two candidates that claim the same branch, worktree, ownership identity
 *     or shared resource key never share one train (the later one is deferred);
 *   - malformed / duplicate-candidate-id inputs are reported as `invalid`;
 *   - adaptive batching caps the batch by queue depth, risk, CI duration,
 *     conflict probability, resource availability and historical failure rates;
 *   - `abstractCommitSha` / `abstractTreeHash` are deterministic SHA-256
 *     "what-if" identifiers (never real git object ids) that let a caller
 *     compare plans without a repository; the real git orchestrator records
 *     the actual composed commit/tree hashes instead;
 *   - failed/incompatible changes are isolated by bisecting the failed train
 *     (`planTrainIsolation`) and rebuilding a fresh train without the culprit;
 *   - transient CI infrastructure failures may be retried only for the `ci`
 *     stage and only up to `maxTransientRetries` extra attempts
 *     (`planTransientRetry`); deterministic failures are never retried.
 *
 * Local git only. No push / fetch / PR / GitHub / network / external status.
 */

import {
  isLocalCIGitSha,
  localCICanonicalJson,
  localCISha256,
} from './localCIEvidenceGate.js';

export const LOCAL_MERGE_TRAIN_SCHEMA = 'shall.localMergeTrain.plan.v1';
export const LOCAL_MERGE_TRAIN_CONFIG_SCHEMA = 'shall.localMergeTrain.config.v1';
export const LOCAL_MERGE_TRAIN_VERSION = 1;
export const LOCAL_MERGE_TRAIN_ISOLATION_SCHEMA = 'shall.localMergeTrain.isolationPlan.v1';
export const LOCAL_MERGE_TRAIN_RETRY_SCHEMA = 'shall.localMergeTrain.retryDecision.v1';

/** Conservative defaults. Callers override via `config`. */
export const LOCAL_MERGE_TRAIN_DEFAULTS = Object.freeze({
  maxTrainSize: 4,
  adaptiveBatching: true,
  targetCiDurationMs: 15 * 60 * 1000,
  riskThreshold: 0.7,
  conflictProbabilityThreshold: 0.35,
  historicalFailureRateThreshold: 0.25,
  maxTransientRetries: 1,
});

/** Optional string risk levels mapped to a [0,1] number. */
export const LOCAL_MERGE_TRAIN_RISK_LEVELS = Object.freeze({ low: 0.15, medium: 0.5, high: 0.85 });

export class LocalMergeTrainError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'LocalMergeTrainError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const isUnit = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

function fail(code, message, details = {}) {
  throw new LocalMergeTrainError(code, message, details);
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (isRecord(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = cloneValue(item);
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sha256Hex(value) {
  return localCISha256(value).slice('sha256:'.length);
}

function shortId(prefix, value) {
  return `${prefix}_${sha256Hex(value).slice(0, 20)}`;
}

function sortedUnique(strings) {
  return [...new Set(strings)].sort();
}

function stringList(value, name) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('local_merge_train/invalid_candidate', `${name} must be an array of strings`);
  const out = [];
  for (const item of value) {
    if (!isText(item)) fail('local_merge_train/invalid_candidate', `${name} entries must be non-empty strings`);
    out.push(item.trim());
  }
  return sortedUnique(out);
}

function optionalText(value) {
  return isText(value) ? value.trim() : null;
}

function riskNumber(value, name) {
  if (value === undefined || value === null) return 0.5;
  if (typeof value === 'string') {
    const level = LOCAL_MERGE_TRAIN_RISK_LEVELS[value.trim().toLowerCase()];
    if (level === undefined) fail('local_merge_train/invalid_candidate', `${name} must be a number in [0,1] or low|medium|high`);
    return level;
  }
  if (!isUnit(value)) fail('local_merge_train/invalid_candidate', `${name} must be a number in [0,1]`);
  return value;
}

function unitNumber(value, name, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  if (!isUnit(value)) fail('local_merge_train/invalid_candidate', `${name} must be a number in [0,1]`);
  return value;
}

function durationNumber(value, name) {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('local_merge_train/invalid_candidate', `${name} must be a non-negative finite number`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Normalise a Local Merge Train config. Missing values take conservative
 * defaults. Unknown keys are ignored; invalid values throw.
 *
 *   maxTrainSize                    hard upper bound of one train (default 4)
 *   adaptiveBatching                apply the adaptive caps (default true)
 *   targetCiDurationMs              estimated CI budget for one batch
 *                                   (default 15 min; `null` disables the cap)
 *   riskThreshold                   candidate risk at/above this => canary (1)
 *   conflictProbabilityThreshold    batch conflict probability at/above => halve
 *   historicalFailureRateThreshold  historical failure rate at/above => halve
 *   maxTransientRetries             extra retries after a transient CI failure
 */
export function normalizeLocalMergeTrainConfig(input = {}) {
  if (input === null || input === undefined) input = {};
  if (!isRecord(input)) fail('local_merge_train/invalid_config', 'config must be an object');
  const d = LOCAL_MERGE_TRAIN_DEFAULTS;
  const maxTrainSize = input.maxTrainSize ?? d.maxTrainSize;
  if (!Number.isInteger(maxTrainSize) || maxTrainSize < 1 || maxTrainSize > 500) {
    fail('local_merge_train/invalid_config', 'maxTrainSize must be an integer between 1 and 500');
  }
  const adaptiveBatching = input.adaptiveBatching ?? d.adaptiveBatching;
  if (typeof adaptiveBatching !== 'boolean') {
    fail('local_merge_train/invalid_config', 'adaptiveBatching must be a boolean');
  }
  const targetCiDurationMs = input.targetCiDurationMs === undefined ? d.targetCiDurationMs : input.targetCiDurationMs;
  if (targetCiDurationMs !== null && targetCiDurationMs !== undefined
    && (typeof targetCiDurationMs !== 'number' || !Number.isFinite(targetCiDurationMs) || targetCiDurationMs <= 0)) {
    fail('local_merge_train/invalid_config', 'targetCiDurationMs must be a positive finite number or null');
  }
  const thresholds = {};
  for (const [key, fallback] of [
    ['riskThreshold', d.riskThreshold],
    ['conflictProbabilityThreshold', d.conflictProbabilityThreshold],
    ['historicalFailureRateThreshold', d.historicalFailureRateThreshold],
  ]) {
    const value = input[key] === undefined ? fallback : input[key];
    if (!isUnit(value)) fail('local_merge_train/invalid_config', `${key} must be a number in [0,1]`);
    thresholds[key] = value;
  }
  const maxTransientRetries = input.maxTransientRetries ?? d.maxTransientRetries;
  if (!Number.isInteger(maxTransientRetries) || maxTransientRetries < 0 || maxTransientRetries > 20) {
    fail('local_merge_train/invalid_config', 'maxTransientRetries must be an integer between 0 and 20');
  }
  return deepFreeze({
    schema: LOCAL_MERGE_TRAIN_CONFIG_SCHEMA,
    version: LOCAL_MERGE_TRAIN_VERSION,
    maxTrainSize,
    adaptiveBatching,
    targetCiDurationMs: targetCiDurationMs ?? null,
    riskThreshold: thresholds.riskThreshold,
    conflictProbabilityThreshold: thresholds.conflictProbabilityThreshold,
    historicalFailureRateThreshold: thresholds.historicalFailureRateThreshold,
    maxTransientRetries,
  });
}

// ---------------------------------------------------------------------------
// Candidate normalisation
// ---------------------------------------------------------------------------

function gatePasses(gateDecision) {
  if (gateDecision === true) return true;
  if (!isRecord(gateDecision)) return false;
  if (gateDecision.decision === 'pass') return true;
  return gateDecision.allowed === true;
}

function gateDecisionLabel(gateDecision) {
  if (gateDecision === true) return 'pass';
  if (isRecord(gateDecision)) {
    if (isText(gateDecision.code)) return gateDecision.code;
    if (typeof gateDecision.decision === 'string') return gateDecision.decision;
    if (gateDecision.allowed === true) return 'pass';
    if (gateDecision.allowed === false) return 'reject';
  }
  if (gateDecision === false) return 'reject';
  return gateDecision === undefined || gateDecision === null ? 'missing' : 'invalid';
}

function normalizeCandidate(raw, index) {
  if (!isRecord(raw)) fail('local_merge_train/invalid_candidate', `candidate[${index}] must be an object`);
  const candidateId = typeof raw.candidateId === 'string' ? raw.candidateId.trim() : '';
  if (!candidateId) fail('local_merge_train/invalid_candidate', `candidate[${index}].candidateId is required`);
  const branch = typeof raw.branch === 'string' ? raw.branch.trim() : '';
  if (!branch) fail('local_merge_train/invalid_candidate', `candidate ${candidateId}.branch is required`);
  if (!isLocalCIGitSha(raw.commitSha)) {
    fail('local_merge_train/invalid_candidate', `candidate ${candidateId}.commitSha must be a 40/64-char git SHA`);
  }
  if (!isLocalCIGitSha(raw.treeHash)) {
    fail('local_merge_train/invalid_candidate', `candidate ${candidateId}.treeHash must be a 40/64-char git SHA`);
  }
  const priority = raw.priority === undefined || raw.priority === null ? 0 : raw.priority;
  if (typeof priority !== 'number' || !Number.isFinite(priority)) {
    fail('local_merge_train/invalid_candidate', `candidate ${candidateId}.priority must be a finite number`);
  }
  const dependencies = stringList(raw.dependencies, 'dependencies');
  const requiredEvidence = stringList(raw.requiredEvidence, 'requiredEvidence');
  const satisfiedEvidence = stringList(raw.satisfiedEvidence, 'satisfiedEvidence');
  const blockingFindings = raw.blockingFindings === undefined || raw.blockingFindings === null ? [] : raw.blockingFindings;
  if (!Array.isArray(blockingFindings)) {
    fail('local_merge_train/invalid_candidate', `candidate ${candidateId}.blockingFindings must be an array`);
  }
  const ownership = isRecord(raw.ownership) ? raw.ownership : {};
  const ownerId = optionalText(raw.ownerId) ?? optionalText(ownership.ownerId);
  const taskId = optionalText(raw.taskId) ?? optionalText(ownership.taskId);
  let ownershipKey = optionalText(raw.ownershipKey) ?? optionalText(ownership.key);
  if (ownershipKey === null && typeof raw.ownership === 'string') ownershipKey = optionalText(raw.ownership);
  if (ownershipKey === null && (ownerId !== null || taskId !== null)) {
    ownershipKey = `${ownerId ?? ''}\u0000${taskId ?? ''}`;
  }
  const worktree = optionalText(raw.worktree) ?? optionalText(raw.worktreePath);
  const resourceKeys = stringList(raw.resourceKeys ?? raw.resources, 'resourceKeys');
  const changedFiles = stringList(raw.changedFiles, 'changedFiles');
  return {
    candidateId,
    branch,
    commitSha: raw.commitSha.toLowerCase(),
    treeHash: raw.treeHash.toLowerCase(),
    priority,
    dependencies,
    risk: riskNumber(raw.risk, `candidate ${candidateId}.risk`),
    estimatedCiDurationMs: durationNumber(raw.estimatedCiDurationMs, `candidate ${candidateId}.estimatedCiDurationMs`),
    requiredEvidence,
    satisfiedEvidence,
    gateDecision: raw.gateDecision ?? null,
    reviewed: raw.reviewed === true,
    eligible: raw.eligible === true,
    blockingFindings,
    conflictProbability: unitNumber(raw.conflictProbability, `candidate ${candidateId}.conflictProbability`, 0),
    historicalFailureRate: unitNumber(raw.historicalFailureRate, `candidate ${candidateId}.historicalFailureRate`, 0),
    ownerId,
    taskId,
    ownershipKey,
    worktree,
    resourceKeys,
    changedFiles,
    sequence: index,
  };
}

function eligibilityReasons(candidate) {
  const reasons = [];
  if (candidate.reviewed !== true) {
    reasons.push({ code: 'not_reviewed', message: 'candidate has no recorded approval review' });
  }
  if (candidate.eligible !== true) {
    reasons.push({ code: 'not_eligible', message: 'candidate is not marked eligible in the queue admission state' });
  }
  if (!gatePasses(candidate.gateDecision)) {
    reasons.push({
      code: 'gate_not_passed',
      message: 'candidate has no explicit passing gate decision',
      details: { gateDecision: gateDecisionLabel(candidate.gateDecision) },
    });
  }
  const missing = candidate.requiredEvidence.filter((name) => !candidate.satisfiedEvidence.includes(name));
  if (missing.length > 0) {
    reasons.push({
      code: 'required_evidence_missing',
      message: 'required evidence has not been satisfied for this candidate',
      details: { missing },
    });
  }
  if (candidate.blockingFindings.length > 0) {
    reasons.push({
      code: 'blocking_findings',
      message: `${candidate.blockingFindings.length} blocking finding(s) remain unresolved`,
      details: { count: candidate.blockingFindings.length },
    });
  }
  return reasons;
}

// ---------------------------------------------------------------------------
// Compatibility (ownership / branch / worktree / shared resources)
// ---------------------------------------------------------------------------

function conflictReasons(candidate, selected) {
  const reasons = [];
  for (const other of selected) {
    if (candidate.branch === other.branch) {
      reasons.push({
        code: 'branch_conflict',
        message: `branch ${candidate.branch} is already claimed by candidate ${other.candidateId} in this train`,
        details: { with: other.candidateId, branch: candidate.branch },
      });
    }
    if (candidate.worktree !== null && candidate.worktree === other.worktree) {
      reasons.push({
        code: 'worktree_conflict',
        message: `worktree ${candidate.worktree} is already claimed by candidate ${other.candidateId} in this train`,
        details: { with: other.candidateId, worktree: candidate.worktree },
      });
    }
    if (candidate.ownershipKey !== null && candidate.ownershipKey === other.ownershipKey) {
      reasons.push({
        code: 'ownership_conflict',
        message: `ownership ${JSON.stringify(candidate.ownershipKey)} is already claimed by candidate ${other.candidateId} in this train`,
        details: { with: other.candidateId, ownershipKey: candidate.ownershipKey },
      });
    }
    const shared = candidate.resourceKeys.filter((key) => other.resourceKeys.includes(key));
    if (shared.length > 0) {
      reasons.push({
        code: 'resource_conflict',
        message: `shared resource key(s) already claimed by candidate ${other.candidateId} in this train`,
        details: { with: other.candidateId, resourceKeys: shared },
      });
    }
  }
  return reasons;
}

function comparePriority(a, b) {
  if (b.priority !== a.priority) return b.priority - a.priority;
  if (a.sequence !== b.sequence) return a.sequence - b.sequence;
  return a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0;
}

function sortReasons(reasons) {
  return reasons
    .map((reason) => ({ ...reason }))
    .sort((a, b) => {
      if (a.code !== b.code) return a.code < b.code ? -1 : 1;
      return localCICanonicalJson(a.details ?? null) < localCICanonicalJson(b.details ?? null) ? -1 : 1;
    });
}

// ---------------------------------------------------------------------------
// Adaptive batching
// ---------------------------------------------------------------------------

function parseHistoricalFailureRates(input) {
  if (input === undefined || input === null) return 0;
  if (typeof input === 'number') {
    if (!isUnit(input)) fail('local_merge_train/invalid_input', 'historicalFailureRates must be in [0,1]');
    return input;
  }
  if (Array.isArray(input)) {
    let max = 0;
    for (const value of input) {
      if (!isUnit(value)) fail('local_merge_train/invalid_input', 'historicalFailureRates entries must be in [0,1]');
      max = Math.max(max, value);
    }
    return max;
  }
  if (isRecord(input)) {
    let max = 0;
    for (const value of Object.values(input)) {
      if (!isUnit(value)) fail('local_merge_train/invalid_input', 'historicalFailureRates values must be in [0,1]');
      max = Math.max(max, value);
    }
    return max;
  }
  fail('local_merge_train/invalid_input', 'historicalFailureRates must be a number, array or object of rates');
}

function computeBatching({ config, eligible, queueDepthInput, resourceAvailability, historicalFailureRateInput, conflictProbabilityInput }) {
  const maxTrainSize = config.maxTrainSize;
  const observedQueueDepth = eligible.length;
  const base = {
    adaptiveBatching: config.adaptiveBatching,
    configuredMaxTrainSize: maxTrainSize,
    queueDepth: observedQueueDepth,
    queueDepthInput: queueDepthInput === undefined ? null : queueDepthInput,
    resourceAvailability,
  };
  if (eligible.length === 0) {
    return {
      ...base,
      effectiveTrainSize: 0,
      limitingFactor: 'no_eligible_candidates',
      factors: [],
    };
  }
  const head = [...eligible].sort(comparePriority).slice(0, maxTrainSize);
  const maxRisk = Math.max(...head.map((candidate) => candidate.risk));
  const maxConflictProbability = Math.max(
    conflictProbabilityInput ?? 0,
    ...head.map((candidate) => candidate.conflictProbability),
  );
  const maxHistoricalFailureRate = Math.max(
    historicalFailureRateInput,
    ...head.map((candidate) => candidate.historicalFailureRate),
  );

  if (!config.adaptiveBatching) {
    const plainCap = Math.min(maxTrainSize, observedQueueDepth, queueDepthInput === undefined ? observedQueueDepth : queueDepthInput);
    return {
      ...base,
      effectiveTrainSize: plainCap,
      limitingFactor: plainCap < maxTrainSize ? 'queue_depth' : 'max_train_size',
      factors: [],
      maxRisk,
      maxConflictProbability,
      maxHistoricalFailureRate,
    };
  }

  const queueDepthObserved = queueDepthInput === undefined
    ? observedQueueDepth
    : Math.min(observedQueueDepth, queueDepthInput);
  const queueDepthCap = Math.min(maxTrainSize, observedQueueDepth, queueDepthObserved);
  let cap = queueDepthCap;
  let limiting = queueDepthCap < maxTrainSize ? 'queue_depth' : 'max_train_size';
  const factors = [];
  factors.push({
    factor: 'queue_depth',
    observed: queueDepthObserved,
    threshold: null,
    cap: queueDepthCap,
    limiting: queueDepthCap < maxTrainSize,
  });

  const availabilityCap = Math.min(cap, resourceAvailability);
  factors.push({
    factor: 'resource_availability',
    observed: resourceAvailability,
    threshold: null,
    cap: Math.max(0, availabilityCap),
    limiting: availabilityCap < cap,
  });
  if (availabilityCap < cap) {
    cap = availabilityCap;
    limiting = 'resource_availability';
  }

  const riskCap = maxRisk >= config.riskThreshold ? Math.min(cap, 1) : cap;
  factors.push({
    factor: 'risk',
    observed: maxRisk,
    threshold: config.riskThreshold,
    cap: riskCap,
    limiting: riskCap < cap,
  });
  if (riskCap < cap) {
    cap = riskCap;
    limiting = 'risk';
  }

  const halfCap = Math.max(1, Math.floor(maxTrainSize / 2));
  const conflictCap = maxConflictProbability >= config.conflictProbabilityThreshold ? Math.min(cap, halfCap) : cap;
  factors.push({
    factor: 'conflict_probability',
    observed: maxConflictProbability,
    threshold: config.conflictProbabilityThreshold,
    cap: conflictCap,
    limiting: conflictCap < cap,
  });
  if (conflictCap < cap) {
    cap = conflictCap;
    limiting = 'conflict_probability';
  }

  const failureCap = maxHistoricalFailureRate >= config.historicalFailureRateThreshold ? Math.min(cap, halfCap) : cap;
  factors.push({
    factor: 'historical_failure_rate',
    observed: maxHistoricalFailureRate,
    threshold: config.historicalFailureRateThreshold,
    cap: failureCap,
    limiting: failureCap < cap,
  });
  if (failureCap < cap) {
    cap = failureCap;
    limiting = 'historical_failure_rate';
  }

  if (config.targetCiDurationMs !== null) {
    let total = 0;
    let fit = 0;
    for (const candidate of head) {
      if (fit > 0 && total + candidate.estimatedCiDurationMs > config.targetCiDurationMs) break;
      total += candidate.estimatedCiDurationMs;
      fit += 1;
    }
    const ciCap = Math.min(cap, Math.max(1, fit));
    factors.push({
      factor: 'ci_duration',
      observed: fit,
      threshold: config.targetCiDurationMs,
      cap: ciCap,
      limiting: ciCap < cap,
    });
    if (ciCap < cap) {
      cap = ciCap;
      limiting = 'ci_duration';
    }
  }

  return {
    ...base,
    effectiveTrainSize: cap,
    limitingFactor: limiting,
    factors,
    maxRisk,
    maxConflictProbability,
    maxHistoricalFailureRate,
  };
}

// ---------------------------------------------------------------------------
// Cycle detection (Kahn) for deferred diagnostics
// ---------------------------------------------------------------------------

function cycleMembers(nodes) {
  const ids = new Set(nodes.map((candidate) => candidate.candidateId));
  const inDegree = new Map();
  const dependents = new Map();
  for (const candidate of nodes) inDegree.set(candidate.candidateId, 0);
  for (const candidate of nodes) {
    for (const dep of candidate.dependencies) {
      if (!ids.has(dep)) continue;
      inDegree.set(candidate.candidateId, (inDegree.get(candidate.candidateId) ?? 0) + 1);
      if (!dependents.has(dep)) dependents.set(dep, []);
      dependents.get(dep).push(candidate.candidateId);
    }
  }
  const queue = [...inDegree.entries()].filter(([, degree]) => degree === 0).map(([id]) => id).sort();
  const removed = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    removed.add(id);
    for (const dependent of dependents.get(id) ?? []) {
      const next = (inDegree.get(dependent) ?? 0) - 1;
      inDegree.set(dependent, next);
      if (next === 0) queue.push(dependent);
    }
  }
  const members = new Set();
  for (const id of ids) if (!removed.has(id)) members.add(id);
  return members;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/**
 * Plan the next deterministic local merge train for a target branch tip.
 *
 * @param {object} input
 * @param {string} input.targetBranch target branch short name
 * @param {string} input.targetTipSha live target branch tip SHA (40/64 hex)
 * @param {Array<object>} input.candidates queued candidate descriptors
 * @param {object} [input.config] Local Merge Train config (see normalize)
 * @param {number} [input.queueDepth] caller-observed queue depth, caps the batch
 * @param {number} [input.resourceAvailability] free isolated workspaces/runners
 * @param {number|number[]|object} [input.historicalFailureRates] observed rates
 * @param {number} [input.conflictProbability] additional queue-level estimate
 * @param {string[]} [input.landedCandidateIds] candidates already merged earlier
 * @returns {object} deep-frozen deterministic plan
 */
export function planLocalMergeTrain(input = {}) {
  if (!isRecord(input)) fail('local_merge_train/invalid_input', 'plan input must be an object');
  const targetRecord = isRecord(input.target) ? input.target : {};
  const targetBranchRaw = input.targetBranch ?? targetRecord.branch;
  const targetTipRaw = input.targetTipSha ?? targetRecord.tipSha ?? targetRecord.baseSha ?? targetRecord.targetTipSha;
  if (!isText(targetBranchRaw)) fail('local_merge_train/invalid_target', 'targetBranch is required');
  if (!isLocalCIGitSha(targetTipRaw)) {
    fail('local_merge_train/invalid_target', 'targetTipSha must be a 40/64-char git SHA');
  }
  const target = { branch: targetBranchRaw.trim(), baseSha: targetTipRaw.toLowerCase() };
  const config = normalizeLocalMergeTrainConfig(input.config ?? {});
  const configDigest = localCISha256(config);

  if (!Array.isArray(input.candidates)) {
    fail('local_merge_train/invalid_input', 'candidates must be an array');
  }
  const queueDepthInput = input.queueDepth;
  if (queueDepthInput !== undefined && (!Number.isInteger(queueDepthInput) || queueDepthInput < 0)) {
    fail('local_merge_train/invalid_input', 'queueDepth must be a non-negative integer');
  }
  const resourceAvailabilityInput = input.resourceAvailability;
  let resourceAvailability = config.maxTrainSize;
  if (resourceAvailabilityInput !== undefined) {
    if (!Number.isInteger(resourceAvailabilityInput) || resourceAvailabilityInput < 0) {
      fail('local_merge_train/invalid_input', 'resourceAvailability must be a non-negative integer');
    }
    resourceAvailability = resourceAvailabilityInput;
  }
  let conflictProbabilityInput = 0;
  if (input.conflictProbability !== undefined) {
    if (!isUnit(input.conflictProbability)) {
      fail('local_merge_train/invalid_input', 'conflictProbability must be a number in [0,1]');
    }
    conflictProbabilityInput = input.conflictProbability;
  }
  const historicalFailureRateInput = parseHistoricalFailureRates(input.historicalFailureRates);
  let landedCandidateIds = [];
  if (input.landedCandidateIds !== undefined) {
    if (!Array.isArray(input.landedCandidateIds)) {
      fail('local_merge_train/invalid_input', 'landedCandidateIds must be an array of strings');
    }
    landedCandidateIds = stringList(input.landedCandidateIds, 'landedCandidateIds');
  }
  const landedSet = new Set(landedCandidateIds);

  // ---- normalise + invalid/duplicate detection ---------------------------
  const invalid = [];
  const idCounts = new Map();
  for (const raw of input.candidates) {
    if (isRecord(raw) && typeof raw.candidateId === 'string' && raw.candidateId.trim()) {
      const id = raw.candidateId.trim();
      idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    }
  }
  const valid = [];
  input.candidates.forEach((raw, index) => {
    let normalized;
    try {
      normalized = normalizeCandidate(raw, index);
    } catch (error) {
      if (!(error instanceof LocalMergeTrainError)) throw error;
      invalid.push({
        index,
        candidateId: isRecord(raw) && isText(raw.candidateId) ? raw.candidateId.trim() : null,
        code: error.code,
        message: error.message,
      });
      return;
    }
    if ((idCounts.get(normalized.candidateId) ?? 0) > 1) {
      invalid.push({
        index,
        candidateId: normalized.candidateId,
        code: 'duplicate_candidate_id',
        message: `candidateId "${normalized.candidateId}" appears ${idCounts.get(normalized.candidateId)} times`,
      });
      return;
    }
    valid.push(normalized);
  });
  invalid.sort((a, b) => a.index - b.index);

  // ---- eligibility -------------------------------------------------------
  const eligible = [];
  const ineligible = [];
  for (const candidate of valid) {
    const reasons = eligibilityReasons(candidate);
    if (reasons.length === 0) eligible.push(candidate);
    else ineligible.push({ candidate, reasons });
  }

  // ---- adaptive batch size ----------------------------------------------
  const batching = computeBatching({
    config,
    eligible,
    queueDepthInput,
    resourceAvailability,
    historicalFailureRateInput,
    conflictProbabilityInput,
  });
  const cap = batching.effectiveTrainSize;

  // ---- deterministic priority + dependency topological selection ---------
  const ordered = [];
  const selectedIds = new Set();
  const isReady = (candidate) => candidate.dependencies.every(
    (dep) => landedSet.has(dep) || selectedIds.has(dep),
  );
  while (ordered.length < cap) {
    const ready = eligible
      .filter((candidate) => !selectedIds.has(candidate.candidateId) && isReady(candidate))
      .sort(comparePriority);
    let pick = null;
    for (const candidate of ready) {
      if (conflictReasons(candidate, ordered).length === 0) {
        pick = candidate;
        break;
      }
    }
    if (!pick) break;
    ordered.push(pick);
    selectedIds.add(pick.candidateId);
  }

  // ---- deferred diagnostics ---------------------------------------------
  const eligibleNotSelected = eligible.filter((candidate) => !selectedIds.has(candidate.candidateId));
  const cycleSet = cycleMembers(eligibleNotSelected);
  const deferred = [];
  for (const { candidate, reasons } of ineligible) {
    deferred.push({ candidateId: candidate.candidateId, reasons: sortReasons(reasons) });
  }
  for (const candidate of eligibleNotSelected) {
    const reasons = [];
    const unmet = candidate.dependencies.filter((dep) => !landedSet.has(dep) && !selectedIds.has(dep));
    if (unmet.length > 0) {
      reasons.push({
        code: 'dependency_unmet',
        message: 'one or more dependencies are not in this train and have not landed yet',
        details: { unmet },
      });
    }
    if (cycleSet.has(candidate.candidateId)) {
      reasons.push({
        code: 'dependency_cycle',
        message: 'candidate is part of (or depends on) a dependency cycle',
      });
    }
    reasons.push(...conflictReasons(candidate, ordered));
    if (reasons.length === 0) {
      reasons.push({
        code: 'batch_capacity',
        message: 'eligible and compatible, but the batch is full under the effective train size',
        details: {
          effectiveTrainSize: cap,
          limitingFactor: batching.limitingFactor,
        },
      });
    }
    deferred.push({ candidateId: candidate.candidateId, reasons: sortReasons(reasons) });
  }
  deferred.sort((a, b) => (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0));

  // ---- entries + abstract SHA / tree chaining ---------------------------
  let parentAbstract = target.baseSha;
  const entries = ordered.map((candidate, index) => {
    const order = index + 1;
    const abstractCommitSha = localCISha256({
      schema: 'shall.localMergeTrain.abstractCommit.v1',
      parentSha: parentAbstract,
      order,
      candidateId: candidate.candidateId,
      commitSha: candidate.commitSha,
      treeHash: candidate.treeHash,
    });
    const abstractTreeHash = localCISha256({
      schema: 'shall.localMergeTrain.abstractTree.v1',
      parentSha: parentAbstract,
      order,
      candidateId: candidate.candidateId,
      commitSha: candidate.commitSha,
      treeHash: candidate.treeHash,
    });
    const entry = {
      order,
      candidateId: candidate.candidateId,
      branch: candidate.branch,
      commitSha: candidate.commitSha,
      treeHash: candidate.treeHash,
      priority: candidate.priority,
      risk: candidate.risk,
      estimatedCiDurationMs: candidate.estimatedCiDurationMs,
      dependencies: [...candidate.dependencies],
      requiredEvidence: [...candidate.requiredEvidence],
      satisfiedEvidence: [...candidate.satisfiedEvidence],
      ownerId: candidate.ownerId,
      taskId: candidate.taskId,
      ownershipKey: candidate.ownershipKey,
      worktree: candidate.worktree,
      resourceKeys: [...candidate.resourceKeys],
      changedFiles: [...candidate.changedFiles],
      conflictProbability: candidate.conflictProbability,
      historicalFailureRate: candidate.historicalFailureRate,
      abstractParentSha: parentAbstract,
      abstractCommitSha,
      abstractTreeHash,
    };
    parentAbstract = abstractCommitSha;
    return entry;
  });

  let train = null;
  if (entries.length > 0) {
    const trainIdentity = {
      schema: 'shall.localMergeTrain.trainIdentity.v1',
      baseSha: target.baseSha,
      entries: entries.map((entry) => ({
        candidateId: entry.candidateId,
        commitSha: entry.commitSha,
        treeHash: entry.treeHash,
      })),
    };
    const trainId = shortId('mtt', trainIdentity);
    train = {
      trainId,
      baseSha: target.baseSha,
      targetTipSha: target.baseSha,
      entries,
      candidateIds: entries.map((entry) => entry.candidateId),
      estimatedCiDurationMs: entries.reduce((sum, entry) => sum + entry.estimatedCiDurationMs, 0),
      maxRisk: Math.max(...entries.map((entry) => entry.risk)),
      finalAbstractCommitSha: entries[entries.length - 1].abstractCommitSha,
      finalAbstractTreeHash: entries[entries.length - 1].abstractTreeHash,
      abstract: true,
    };
  }

  const summary = {
    inputCount: input.candidates.length,
    validCount: valid.length,
    eligibleCount: eligible.length,
    selectedCount: entries.length,
    deferredCount: deferred.length,
    invalidCount: invalid.length,
  };

  const planBody = {
    schema: LOCAL_MERGE_TRAIN_SCHEMA,
    version: LOCAL_MERGE_TRAIN_VERSION,
    target,
    baseSha: target.baseSha,
    config,
    configDigest,
    batching,
    landedCandidateIds,
    train,
    deferred,
    invalid,
    summary,
  };
  const planId = shortId('plan', planBody);
  return deepFreeze({ ...planBody, planId });
}

// ---------------------------------------------------------------------------
// Isolation + retry decisions
// ---------------------------------------------------------------------------

/**
 * Bisect a failed or conflicting train: the next plan is capped at the first
 * half (ceil) of the failed train so the next validation probes a prefix.
 * Once a sub-train passes it is merged (by the orchestrator) and the remaining
 * candidates are rebuilt on the new tip. A single-candidate failure is
 * isolated (returned to its owner) instead of being retried.
 */
export function planTrainIsolation({ train, config } = {}) {
  if (!isRecord(train) || !Array.isArray(train.entries) || train.entries.length === 0) {
    fail('local_merge_train/invalid_train', 'planTrainIsolation requires a train with at least one entry');
  }
  if (config !== undefined) normalizeLocalMergeTrainConfig(config);
  const n = train.entries.length;
  if (n <= 1) {
    return deepFreeze({
      schema: LOCAL_MERGE_TRAIN_ISOLATION_SCHEMA,
      version: LOCAL_MERGE_TRAIN_VERSION,
      strategy: 'bisect',
      mode: 'isolate',
      failedTrainId: train.trainId ?? null,
      failedTrainSize: n,
      nextTrainSize: 1,
      probeCandidateIds: [],
      remainderCandidateIds: [],
      isolateCandidateId: train.entries[0].candidateId ?? null,
      requireFreshValidation: true,
    });
  }
  const nextTrainSize = Math.max(1, Math.ceil(n / 2));
  const probe = train.entries.slice(0, nextTrainSize);
  const remainder = train.entries.slice(nextTrainSize);
  return deepFreeze({
    schema: LOCAL_MERGE_TRAIN_ISOLATION_SCHEMA,
    version: LOCAL_MERGE_TRAIN_VERSION,
    strategy: 'bisect',
    mode: 'bisect',
    failedTrainId: train.trainId ?? null,
    failedTrainSize: n,
    nextTrainSize,
    probeCandidateIds: probe.map((entry) => entry.candidateId),
    remainderCandidateIds: remainder.map((entry) => entry.candidateId),
    isolateCandidateId: null,
    requireFreshValidation: true,
  });
}

/**
 * Decide whether a failed stage may be retried. Only the `ci` stage (injected
 * test runner) is retryable, and only for an explicitly transient failure and
 * only while `attemptsSoFar <= maxTransientRetries` (so the total number of CI
 * attempts for one composed candidate is `1 + maxTransientRetries`).
 * Deterministic failures are never retried.
 */
export function planTransientRetry({ stage, transient = false, attemptsSoFar = 0, config } = {}) {
  if (!Number.isInteger(attemptsSoFar) || attemptsSoFar < 0) {
    fail('local_merge_train/invalid_input', 'attemptsSoFar must be a non-negative integer');
  }
  const cfg = isRecord(config) && config.schema === LOCAL_MERGE_TRAIN_CONFIG_SCHEMA
    ? config
    : normalizeLocalMergeTrainConfig(config ?? {});
  let retry = false;
  let reason;
  if (stage !== 'ci') {
    reason = 'stage_not_retryable';
  } else if (transient !== true) {
    reason = 'non_transient';
  } else if (attemptsSoFar > cfg.maxTransientRetries) {
    reason = 'transient_retry_limit_reached';
  } else {
    retry = true;
    reason = 'transient_stage_bounded';
  }
  return deepFreeze({
    schema: LOCAL_MERGE_TRAIN_RETRY_SCHEMA,
    version: LOCAL_MERGE_TRAIN_VERSION,
    stage: stage ?? null,
    transient: transient === true,
    attemptsSoFar,
    maxTransientRetries: cfg.maxTransientRetries,
    totalAttemptsAllowed: cfg.maxTransientRetries + 1,
    retry,
    nextAttempt: retry ? attemptsSoFar + 1 : null,
    reason,
  });
}

// Re-exported helper used by the orchestrator/tests for stable canonical
// serialisation of plan objects (same canonical form as the Local CI gate).
export function localMergeTrainCanonicalJson(value) {
  return localCICanonicalJson(value);
}

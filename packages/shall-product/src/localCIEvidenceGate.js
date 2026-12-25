/**
 * P0-CI-MERGE-GATE — pure deterministic Local CI evidence + merge gate.
 *
 * This module is a data-in/data-out gate for the local-only merge path. It
 * consumes:
 *   - a merge candidate (exact repo id, target branch, candidate commit SHA,
 *     candidate tree hash, target base SHA, observed target tip, config and
 *     lockfile hashes, runtime/toolchain versions, ownership claim, reviews,
 *     merge authorization and blocking findings);
 *   - an evidenceSet of Local CI evidence records (possibly produced on
 *     several devices / architectures);
 *   - a versioned merge policy declaring required tests, security checks,
 *     architecture checks and required architectures.
 *
 * It returns a frozen decision object: `decision: 'pass' | 'reject'`,
 * machine-readable findings and a binding digest over every input the merge
 * was authorised against.
 *
 * Purity / determinism contract:
 *   - no filesystem, git, network, process, timer or randomness access;
 *   - the caller MUST supply `now` (ISO string, Date or epoch milliseconds);
 *   - inputs are never mutated and the returned decision is deeply frozen;
 *   - identical inputs always produce byte-identical decisions;
 *   - all digests are SHA-256 over a canonical (sorted-key) JSON encoding.
 *
 * Fail-closed rules (see docs/implementation/workstreams/local-ci-merge-gate.md):
 *   - every submitted evidence record must bind to the exact candidate repo,
 *     branch, commit, tree, base, candidate id, merge train (when present),
 *     config hashes, lockfile hashes, runtime versions, toolchain versions
 *     and policy id/version;
 *   - evidence must be fresh (max age), not future-dated, self-consistent
 *     (digest, outcome counts vs checks), include artifact hashes + a log
 *     digest and every mandatory check must be `pass` (skip is never a pass);
 *   - the observed target tip must equal the candidate base SHA (no TOCTOU);
 *   - every policy-required test/security/architecture check must have a
 *     passing result on every policy-required architecture (arm64 and x86_64
 *     are evaluated separately; evidence from one architecture never satisfies
 *     the other);
 *   - reviews must be approved for this exact commit by non-self reviewers,
 *     meet minimum counts / named reviewers / roles, and any
 *     changes_requested review for this commit blocks;
 *   - exactly one active ownership claim must exist, match the branch/task
 *     and policy constraints; conflicting or duplicate active claims block;
 *   - the merger must be authorised by the policy (actor list or role),
 *     never self-authorise when the policy forbids it, and hold a grant bound
 *     to this exact commit, base, policy id/version and (when present) an
 *     unexpired expiry;
 *   - any blocking finding rejects;
 *   - narrative, verbal or LLM "confirmation" fields are not inspected and can
 *     never satisfy any requirement.
 *
 * Honesty limit: this gate is pure. It does not read git or hashes from disk.
 * The real-git adapter (apps/local-runtime/src/localCIMergeGateIntegrator.js)
 * reads the tree/tip from git, optionally compares observed artifact/log
 * hashes, and re-evaluates the gate immediately before the atomic ref update.
 */

import { createHash } from 'node:crypto';

export const LOCAL_CI_EVIDENCE_SCHEMA = 'shall.localCI.evidence.v1';
export const LOCAL_CI_POLICY_SCHEMA = 'shall.localCI.mergePolicy.v1';
export const LOCAL_CI_DECISION_SCHEMA = 'shall.localCI.mergeGateDecision.v1';
export const LOCAL_CI_VERSION = 1;

export const LOCAL_CI_ARCHITECTURES = Object.freeze(['arm64', 'x86_64']);
export const LOCAL_CI_CHECK_CATEGORIES = Object.freeze(['test', 'security', 'architecture', 'build']);
export const LOCAL_CI_CHECK_STATUSES = Object.freeze(['pass', 'fail', 'skip']);
export const LOCAL_CI_REVIEW_STATES = Object.freeze(['approved', 'changes_requested', 'pending', 'dismissed']);
export const LOCAL_CI_REQUIRED_CATEGORIES = Object.freeze({
  requiredTests: 'test',
  requiredSecurityChecks: 'security',
  requiredArchitectureChecks: 'architecture',
});
export const DEFAULT_MAX_EVIDENCE_AGE_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_MAX_FUTURE_SKEW_MS = 60 * 1000;

export class LocalCIGateError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'LocalCIGateError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const DIGEST_RE = /^(?:sha256:[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const GIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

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

/** Canonical deterministic JSON (sorted object keys, undefined dropped). */
export function localCICanonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(localCICanonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${localCICanonicalJson(value[key])}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
  return JSON.stringify(value);
}

/** SHA-256 digest (prefixed `sha256:`) over the canonical JSON of `value`. */
export function localCISha256(value) {
  return `sha256:${createHash('sha256').update(localCICanonicalJson(value), 'utf8').digest('hex')}`;
}

export function isLocalCIDigest(value) {
  return typeof value === 'string' && DIGEST_RE.test(value);
}

export function isLocalCISha256(value) {
  return typeof value === 'string' && SHA256_RE.test(value);
}

export function isLocalCIGitSha(value) {
  return typeof value === 'string' && GIT_SHA_RE.test(value);
}

function parseNowMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

function sameJson(a, b) {
  return localCICanonicalJson(a) === localCICanonicalJson(b);
}

// ---------------------------------------------------------------------------
// Digests
// ---------------------------------------------------------------------------

/** Digest of the evidence record body (the `digest` field itself excluded). */
export function digestLocalCIEvidence(record) {
  if (!isRecord(record)) throw new LocalCIGateError('evidence/invalid', 'evidence record must be an object');
  const { digest: _ignored, ...body } = record;
  return localCISha256(body);
}

export function digestLocalCICandidate(candidate) {
  return localCISha256(candidate ?? null);
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

function normaliseStringList(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new LocalCIGateError('policy/invalid', `${name} must be an array`);
  const out = [];
  for (const item of value) {
    if (!isText(item)) throw new LocalCIGateError('policy/invalid', `${name} entries must be non-empty strings`);
    if (!out.includes(item)) out.push(item);
  }
  return out.sort();
}

function normaliseVersionMap(value, name) {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new LocalCIGateError('policy/invalid', `${name} must be an object of version strings`);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (!isText(key) || !isText(value[key])) {
      throw new LocalCIGateError('policy/invalid', `${name} must map names to non-empty version strings`);
    }
    out[key] = value[key];
  }
  return out;
}

function normaliseHashMap(value, name) {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new LocalCIGateError('policy/invalid', `${name} must be an object of digests`);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (!isText(key) || !isLocalCIDigest(value[key])) {
      throw new LocalCIGateError('policy/invalid', `${name} must map names to SHA-256 (or git object) digests`);
    }
    out[key] = value[key];
  }
  return out;
}

/**
 * Normalise and validate a Local CI merge policy. Missing optional fields get
 * conservative defaults; required tests and required security checks can
 * never be silently empty.
 */
export function normalizeLocalCIPolicy(input) {
  if (!isRecord(input)) throw new LocalCIGateError('policy/invalid', 'policy must be an object');
  const schema = input.schema ?? LOCAL_CI_POLICY_SCHEMA;
  if (schema !== LOCAL_CI_POLICY_SCHEMA) throw new LocalCIGateError('policy/invalid', `unsupported policy schema: ${schema}`);
  const version = input.version ?? LOCAL_CI_VERSION;
  if (!Number.isInteger(version) || version < 1) throw new LocalCIGateError('policy/invalid', 'policy version must be a positive integer');
  if (!isText(input.policyId)) throw new LocalCIGateError('policy/invalid', 'policyId is required');

  const requiredTests = normaliseStringList(input.requiredTests, 'requiredTests');
  const requiredSecurityChecks = normaliseStringList(input.requiredSecurityChecks, 'requiredSecurityChecks');
  const requiredArchitectureChecks = normaliseStringList(input.requiredArchitectureChecks, 'requiredArchitectureChecks');
  if (requiredTests.length === 0) throw new LocalCIGateError('policy/invalid', 'policy must declare at least one required test');
  if (requiredSecurityChecks.length === 0) throw new LocalCIGateError('policy/invalid', 'policy must declare at least one required security check');
  const requiredArchitectures = normaliseStringList(
    input.requiredArchitectures === undefined ? [...LOCAL_CI_ARCHITECTURES] : input.requiredArchitectures,
    'requiredArchitectures',
  );
  const requiredSuites = normaliseStringList(input.requiredSuites, 'requiredSuites');

  const freshnessInput = input.freshness ?? {};
  if (!isRecord(freshnessInput)) throw new LocalCIGateError('policy/invalid', 'freshness must be an object');
  const maxEvidenceAgeMs = freshnessInput.maxEvidenceAgeMs ?? DEFAULT_MAX_EVIDENCE_AGE_MS;
  const maxFutureSkewMs = freshnessInput.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS;
  if (typeof maxEvidenceAgeMs !== 'number' || !Number.isFinite(maxEvidenceAgeMs) || maxEvidenceAgeMs <= 0) {
    throw new LocalCIGateError('policy/invalid', 'freshness.maxEvidenceAgeMs must be a positive finite number');
  }
  if (typeof maxFutureSkewMs !== 'number' || !Number.isFinite(maxFutureSkewMs) || maxFutureSkewMs < 0) {
    throw new LocalCIGateError('policy/invalid', 'freshness.maxFutureSkewMs must be a non-negative finite number');
  }

  const reviewInput = input.review ?? {};
  if (!isRecord(reviewInput)) throw new LocalCIGateError('policy/invalid', 'review must be an object');
  const minimumApprovals = reviewInput.minimumApprovals ?? 1;
  if (!Number.isInteger(minimumApprovals) || minimumApprovals < 0) {
    throw new LocalCIGateError('policy/invalid', 'review.minimumApprovals must be a non-negative integer');
  }
  const requiredReviewers = normaliseStringList(reviewInput.requiredReviewers, 'review.requiredReviewers');
  const requiredRoles = normaliseStringList(reviewInput.requiredRoles, 'review.requiredRoles');
  if (minimumApprovals === 0 && requiredReviewers.length === 0 && requiredRoles.length === 0) {
    throw new LocalCIGateError('policy/invalid', 'review policy cannot be empty (require approvals, reviewers or roles)');
  }
  const review = {
    minimumApprovals,
    requiredReviewers,
    requiredRoles,
    prohibitSelfApproval: reviewInput.prohibitSelfApproval !== false,
  };

  const ownershipInput = input.ownership ?? {};
  if (!isRecord(ownershipInput)) throw new LocalCIGateError('policy/invalid', 'ownership must be an object');
  const allowedStatuses = normaliseStringList(ownershipInput.allowedStatuses ?? ['active'], 'ownership.allowedStatuses');
  if (allowedStatuses.length === 0) allowedStatuses.push('active');
  const ownership = {
    requiredOwnerId: isText(ownershipInput.requiredOwnerId) ? ownershipInput.requiredOwnerId : null,
    requiredTaskId: isText(ownershipInput.requiredTaskId) ? ownershipInput.requiredTaskId : null,
    requiredBranch: isText(ownershipInput.requiredBranch) ? ownershipInput.requiredBranch : null,
    allowedStatuses,
  };

  const authInput = input.mergeAuthorization ?? {};
  if (!isRecord(authInput)) throw new LocalCIGateError('policy/invalid', 'mergeAuthorization must be an object');
  const authorizedActors = normaliseStringList(authInput.authorizedActors, 'mergeAuthorization.authorizedActors');
  const authorizedRoles = normaliseStringList(authInput.authorizedRoles, 'mergeAuthorization.authorizedRoles');
  if (authorizedActors.length === 0 && authorizedRoles.length === 0) {
    throw new LocalCIGateError('policy/invalid', 'mergeAuthorization must authorise at least one actor or role');
  }
  const mergeAuthorization = {
    authorizedActors,
    authorizedRoles,
    prohibitSelfAuthorization: authInput.prohibitSelfAuthorization !== false,
  };

  return deepFreeze({
    schema: LOCAL_CI_POLICY_SCHEMA,
    version,
    policyId: input.policyId,
    requiredTests,
    requiredSecurityChecks,
    requiredArchitectureChecks,
    requiredArchitectures,
    requiredSuites,
    freshness: { maxEvidenceAgeMs, maxFutureSkewMs },
    review,
    ownership,
    mergeAuthorization,
    requiredRuntimeVersions: normaliseVersionMap(input.requiredRuntimeVersions, 'requiredRuntimeVersions'),
    requiredToolchainVersions: normaliseVersionMap(input.requiredToolchainVersions, 'requiredToolchainVersions'),
    expectedConfigHashes: normaliseHashMap(input.expectedConfigHashes, 'expectedConfigHashes'),
    expectedLockfileHashes: normaliseHashMap(input.expectedLockfileHashes, 'expectedLockfileHashes'),
  });
}

/** Build (and freeze) a validated Local CI merge policy. */
export function createLocalCIPolicy(input) {
  return normalizeLocalCIPolicy(input);
}

// ---------------------------------------------------------------------------
// Evidence record
// ---------------------------------------------------------------------------

function normaliseVersionObject(value, name, { requireNode = false, allowEmpty = false } = {}) {
  if (!isRecord(value)) throw new LocalCIGateError('evidence/invalid', `${name} must be an object of version strings`);
  const keys = Object.keys(value);
  if (keys.length === 0 && !allowEmpty) throw new LocalCIGateError('evidence/invalid', `${name} must not be empty`);
  const out = {};
  for (const key of keys.sort()) {
    if (!isText(key) || !isText(value[key])) {
      throw new LocalCIGateError('evidence/invalid', `${name} must map names to non-empty version strings`);
    }
    out[key] = value[key];
  }
  if (requireNode && !isText(out.node)) throw new LocalCIGateError('evidence/invalid', `${name}.node is required`);
  return out;
}

function normaliseEvidenceHashMap(value, name, { strictSha256 = false } = {}) {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new LocalCIGateError('evidence/invalid', `${name} must be a non-empty object of hashes`);
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (strictSha256 && (!isText(key) || typeof value[key] !== 'string' || !SHA256_RE.test(value[key]))) {
      throw new LocalCIGateError('evidence/invalid_artifact_digest', `artifactHashes.${key} must be sha256:<hex>`);
    }
    if (!strictSha256 && (!isText(key) || !isLocalCIDigest(value[key]))) {
      throw new LocalCIGateError('evidence/invalid', `${name} must map names to SHA-256 (or git object) digests`);
    }
    out[key] = value[key];
  }
  return out;
}

function normaliseOutcomes(value) {
  if (!isRecord(value)) throw new LocalCIGateError('evidence/invalid', 'outcomes must be an object with pass/fail/skip counts');
  const out = {};
  for (const key of ['pass', 'fail', 'skip']) {
    const n = value[key];
    if (!Number.isInteger(n) || n < 0) throw new LocalCIGateError('evidence/invalid', `outcomes.${key} must be a non-negative integer`);
    out[key] = n;
  }
  return out;
}

function normaliseChecks(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LocalCIGateError('evidence/invalid', 'checks must be a non-empty array of named check results');
  }
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (!isRecord(item)) throw new LocalCIGateError('evidence/invalid', 'each check must be an object');
    if (!isText(item.id)) throw new LocalCIGateError('evidence/invalid', 'check.id is required');
    if (!LOCAL_CI_CHECK_CATEGORIES.includes(item.category)) {
      throw new LocalCIGateError('evidence/invalid', `check.category must be one of ${LOCAL_CI_CHECK_CATEGORIES.join(', ')}`);
    }
    if (!LOCAL_CI_CHECK_STATUSES.includes(item.status)) {
      throw new LocalCIGateError('evidence/invalid', `check.status must be one of ${LOCAL_CI_CHECK_STATUSES.join(', ')}`);
    }
    if (item.mandatory !== undefined && typeof item.mandatory !== 'boolean') {
      throw new LocalCIGateError('evidence/invalid', 'check.mandatory must be boolean when present');
    }
    const key = `${item.category}\u0000${item.id}`;
    if (seen.has(key)) throw new LocalCIGateError('evidence/invalid', `duplicate check ${item.category}:${item.id}`);
    seen.add(key);
    out.push({
      id: item.id,
      category: item.category,
      status: item.status,
      mandatory: item.mandatory !== false,
      ...(isText(item.message) ? { message: item.message.slice(0, 500) } : {}),
    });
  }
  return out.sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Normalise + validate an evidence record body. Does not invent required
 * fields. The returned record includes a checked `digest` unless
 * `requireDigest` is false (used by createLocalCIEvidence before hashing).
 */
function normaliseEvidenceRecord(input, { requireDigest = true } = {}) {
  if (!isRecord(input)) throw new LocalCIGateError('evidence/invalid', 'evidence record must be an object');
  if (input.schema !== LOCAL_CI_EVIDENCE_SCHEMA) throw new LocalCIGateError('evidence/invalid', `unsupported evidence schema: ${input.schema}`);
  if (input.version !== LOCAL_CI_VERSION) throw new LocalCIGateError('evidence/invalid', `unsupported evidence version: ${input.version}`);
  if (requireDigest) {
    if (!SHA256_RE.test(input.digest ?? '')) throw new LocalCIGateError('evidence/digest_missing', 'evidence.digest must be sha256:<hex>');
  }
  for (const field of ['evidenceId', 'repoId', 'branch', 'deviceId', 'os', 'suiteId', 'policyId']) {
    if (!isText(input[field])) throw new LocalCIGateError('evidence/invalid', `${field} is required`);
  }
  for (const field of ['commitSha', 'treeHash', 'baseSha']) {
    if (!isLocalCIGitSha(input[field])) throw new LocalCIGateError('evidence/invalid', `${field} must be a 40/64-char git SHA`);
  }
  if (input.candidateId !== undefined && input.candidateId !== null && !isText(input.candidateId)) {
    throw new LocalCIGateError('evidence/invalid', 'candidateId must be a non-empty string when present');
  }
  if (input.mergeTrainId !== undefined && input.mergeTrainId !== null && !isText(input.mergeTrainId)) {
    throw new LocalCIGateError('evidence/invalid', 'mergeTrainId must be a non-empty string when present');
  }
  if (!isText(input.architecture)) throw new LocalCIGateError('evidence/invalid', 'architecture is required');
  const policyVersion = input.policyVersion;
  if (!Number.isInteger(policyVersion) || policyVersion < 1) throw new LocalCIGateError('evidence/invalid', 'policyVersion must be a positive integer');

  const runtimeVersions = normaliseVersionObject(input.runtimeVersions, 'runtimeVersions', { requireNode: true });
  const toolchainVersions = input.toolchainVersions === undefined
    ? {}
    : normaliseVersionObject(input.toolchainVersions, 'toolchainVersions', { allowEmpty: true });
  const lockfileHashes = normaliseEvidenceHashMap(input.lockfileHashes, 'lockfileHashes');
  const configHashes = normaliseEvidenceHashMap(input.configHashes, 'configHashes');

  const startedAtMs = parseNowMs(input.startedAt);
  const endedAtMs = parseNowMs(input.endedAt);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
    throw new LocalCIGateError('evidence/invalid_timestamps', 'startedAt and endedAt must be valid timestamps');
  }
  if (endedAtMs < startedAtMs) throw new LocalCIGateError('evidence/invalid_timestamps', 'endedAt must not precede startedAt');
  if (!isText(input.startedAt) || !isText(input.endedAt)) {
    throw new LocalCIGateError('evidence/invalid_timestamps', 'startedAt and endedAt must be ISO timestamp strings');
  }

  const outcomes = normaliseOutcomes(input.outcomes);
  const checks = normaliseChecks(input.checks);
  const counted = { pass: 0, fail: 0, skip: 0 };
  for (const check of checks) counted[check.status] += 1;
  for (const key of ['pass', 'fail', 'skip']) {
    if (counted[key] !== outcomes[key]) {
      throw new LocalCIGateError('evidence/outcomes_inconsistent', `outcomes.${key}=${outcomes[key]} does not match checks (${counted[key]})`);
    }
  }
  if (!isText(input.logDigest) || !SHA256_RE.test(input.logDigest)) {
    throw new LocalCIGateError('evidence/invalid_log_digest', 'logDigest must be sha256:<hex>');
  }
  const artifactHashes = normaliseEvidenceHashMap(input.artifactHashes, 'artifactHashes', { strictSha256: true });

  const out = {
    schema: LOCAL_CI_EVIDENCE_SCHEMA,
    version: LOCAL_CI_VERSION,
    evidenceId: input.evidenceId,
    repoId: input.repoId,
    branch: input.branch,
    commitSha: input.commitSha,
    treeHash: input.treeHash,
    baseSha: input.baseSha,
    candidateId: input.candidateId ?? null,
    mergeTrainId: input.mergeTrainId ?? null,
    deviceId: input.deviceId,
    os: input.os,
    architecture: input.architecture,
    runtimeVersions,
    toolchainVersions,
    lockfileHashes,
    configHashes,
    suiteId: input.suiteId,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    outcomes,
    checks,
    artifactHashes,
    logDigest: input.logDigest,
    policyId: input.policyId,
    policyVersion,
  };
  if (Array.isArray(input.blockingFindings) && input.blockingFindings.length > 0) {
    out.blockingFindings = cloneValue(input.blockingFindings);
  }
  if (requireDigest) out.digest = input.digest;
  return out;
}

/**
 * Build a normalised, digest-sealed Local CI evidence record. `outcomes` may
 * be omitted and is then derived from `checks`; every other field is
 * required. The record is deep-frozen.
 */
export function createLocalCIEvidence(input) {
  if (!isRecord(input)) throw new LocalCIGateError('evidence/invalid', 'evidence input must be an object');
  const seed = { schema: LOCAL_CI_EVIDENCE_SCHEMA, version: LOCAL_CI_VERSION, ...input };
  if (seed.outcomes === undefined) {
    const checks = normaliseChecks(seed.checks);
    const counted = { pass: 0, fail: 0, skip: 0 };
    for (const check of checks) counted[check.status] += 1;
    seed.outcomes = counted;
  }
  const body = normaliseEvidenceRecord(seed, { requireDigest: false });
  const digest = digestLocalCIEvidence(body);
  return deepFreeze({ ...body, digest });
}

/** Validate a sealed evidence record. Returns `{ valid, code?, message? }`. */
export function validateLocalCIEvidence(record) {
  try {
    if (!isRecord(record)) throw new LocalCIGateError('evidence/invalid', 'evidence record must be an object');
    const expected = digestLocalCIEvidence(record);
    if (!isText(record.digest)) return { valid: false, code: 'evidence/digest_missing', message: 'evidence.digest is missing' };
    if (record.digest !== expected) {
      return { valid: false, code: 'evidence/digest_mismatch', message: 'evidence digest does not match its body', expected };
    }
    normaliseEvidenceRecord(record, { requireDigest: true });
    return { valid: true, code: 'evidence/valid', digest: expected };
  } catch (error) {
    return {
      valid: false,
      code: error instanceof LocalCIGateError ? error.code : 'evidence/invalid',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Gate evaluation
// ---------------------------------------------------------------------------

function freezeFinding(finding) {
  return Object.freeze({
    code: finding.code,
    message: finding.message,
    ...(finding.details === undefined ? {} : { details: deepFreeze(cloneValue(finding.details)) }),
  });
}

function normaliseGateArguments(candidateOrInput, evidenceSetArg, policyArg, requirementsArg) {
  if (
    candidateOrInput !== null && typeof candidateOrInput === 'object' && !Array.isArray(candidateOrInput)
    && Object.prototype.hasOwnProperty.call(candidateOrInput, 'candidate')
    && Object.prototype.hasOwnProperty.call(candidateOrInput, 'evidenceSet')
    && Object.prototype.hasOwnProperty.call(candidateOrInput, 'policy')
  ) {
    return {
      candidate: candidateOrInput.candidate,
      evidenceSet: candidateOrInput.evidenceSet,
      policy: candidateOrInput.policy,
      requirements: candidateOrInput.requirements,
      now: candidateOrInput.now,
    };
  }
  return { candidate: candidateOrInput, evidenceSet: evidenceSetArg, policy: policyArg, requirements: requirementsArg, now: undefined };
}

function normaliseEvidenceSet(evidenceSet) {
  if (Array.isArray(evidenceSet)) return evidenceSet;
  if (isRecord(evidenceSet) && Array.isArray(evidenceSet.records)) return evidenceSet.records;
  if (isRecord(evidenceSet) && evidenceSet.schema === LOCAL_CI_EVIDENCE_SCHEMA) return [evidenceSet];
  return null;
}

/**
 * Deterministic Local CI merge gate.
 *
 * Supported call shapes:
 *   evaluateLocalCIMergeGate({ candidate, evidenceSet, policy, requirements, now })
 *   evaluateLocalCIMergeGate(candidate, evidenceSet, policy, requirements)
 *
 * `requirements` accepts:
 *   reviews            — review records (defaults to candidate.reviews)
 *   ownership          — ownership claim, array of claims or { claims: [...] }
 *                        (defaults to candidate.ownership)
 *   authorization      — merge authorization grant (defaults to
 *                        candidate.mergeAuthorization)
 *   blockingFindings   — additional blocking findings (defaults to
 *                        candidate.blockingFindings)
 *   observedArtifactHashes / observedLogDigest — independently observed
 *                        hashes to compare with every evidence record
 *   now                — required clock (ISO string, Date or epoch ms)
 */
export function evaluateLocalCIMergeGate(candidateOrInput, evidenceSetArg, policyArg, requirementsArg) {
  const args = normaliseGateArguments(candidateOrInput, evidenceSetArg, policyArg, requirementsArg);
  const candidate = args.candidate;
  const evidenceInput = args.evidenceSet;
  const requirements = isRecord(args.requirements) ? args.requirements : {};
  const nowValue = args.now !== undefined ? args.now : requirements.now;
  const nowMs = parseNowMs(nowValue);
  const findings = [];
  const add = (code, message, details) => {
    findings.push(details === undefined ? { code, message } : { code, message, details });
  };

  // ---- policy -------------------------------------------------------------
  let policy = null;
  try {
    policy = normalizeLocalCIPolicy(args.policy);
  } catch (error) {
    add(error instanceof LocalCIGateError ? error.code : 'policy/invalid', error instanceof Error ? error.message : String(error));
  }
  if (!Number.isFinite(nowMs)) add('gate/now_required', 'an explicit valid now (ISO string, Date or epoch ms) is required');

  // ---- candidate basics ---------------------------------------------------
  let candidateOk = true;
  if (!isRecord(candidate)) {
    add('candidate/invalid', 'candidate must be an object');
    candidateOk = false;
  }
  const c = candidateOk ? candidate : {};
  if (candidateOk) {
    for (const field of ['candidateId', 'repoId', 'branch']) {
      if (!isText(c[field])) { add('candidate/invalid', `candidate.${field} is required`); candidateOk = false; }
    }
    for (const field of ['commitSha', 'treeHash', 'baseSha']) {
      if (!isLocalCIGitSha(c[field])) { add('candidate/invalid', `candidate.${field} must be a 40/64-char git SHA`); candidateOk = false; }
    }
    if (!isLocalCIGitSha(c.targetTipSha)) {
      add('candidate/target_tip_unobserved', 'candidate.targetTipSha (live observed target tip) is required');
    } else if (isLocalCIGitSha(c.baseSha) && c.baseSha !== c.targetTipSha) {
      add('target/base_moved', 'the target branch tip moved away from the candidate base SHA (TOCTOU)', {
        baseSha: c.baseSha, targetTipSha: c.targetTipSha,
      });
    }
    if (c.mergeTrainId !== undefined && c.mergeTrainId !== null && !isText(c.mergeTrainId)) {
      add('candidate/invalid', 'candidate.mergeTrainId must be a non-empty string when present');
      candidateOk = false;
    }
    for (const field of ['configHashes', 'lockfileHashes']) {
      const map = c[field];
      if (!isRecord(map) || Object.keys(map).length === 0) {
        add('candidate/invalid', `candidate.${field} must be a non-empty object of hashes`);
        candidateOk = false;
      } else {
        for (const [key, value] of Object.entries(map)) {
          if (!isText(key) || !isLocalCIDigest(value)) {
            add('candidate/invalid', `candidate.${field}.${key} must be a digest`);
            candidateOk = false;
          }
        }
      }
    }
    try {
      normaliseVersionObject(c.runtimeVersions, 'candidate.runtimeVersions', { requireNode: true });
      if (c.toolchainVersions !== undefined) normaliseVersionObject(c.toolchainVersions, 'candidate.toolchainVersions', { allowEmpty: true });
    } catch (error) {
      add('candidate/invalid', error instanceof Error ? error.message : String(error));
      candidateOk = false;
    }
  }

  // ---- ownership ----------------------------------------------------------
  let ownershipClaim = null;
  {
    const ownershipInput = requirements.ownership !== undefined ? requirements.ownership : c.ownership;
    let claims = [];
    if (Array.isArray(ownershipInput)) claims = ownershipInput;
    else if (isRecord(ownershipInput) && Array.isArray(ownershipInput.claims)) claims = ownershipInput.claims;
    else if (isRecord(ownershipInput)) claims = [ownershipInput];
    if (claims.length === 0) {
      add('ownership/missing', 'an ownership claim is required');
    } else {
      const allowed = policy ? policy.ownership.allowedStatuses : ['active'];
      const active = claims.filter((claim) => isRecord(claim) && allowed.includes(claim.status ?? 'active'));
      if (active.length === 0) {
        add('ownership/inactive', 'no active ownership claim is held for this candidate');
      } else if (active.length > 1) {
        const identities = new Set(active.map((claim) => `${claim.ownerId ?? ''}\u0000${claim.taskId ?? ''}\u0000${claim.branch ?? ''}`));
        if (identities.size > 1) add('ownership/conflict', 'conflicting active ownership claims exist for this candidate');
        else add('ownership/duplicate', 'duplicate active ownership claims exist for this candidate');
      } else {
        const claim = active[0];
        if (!isText(claim.ownerId) || !isText(claim.taskId) || !isText(claim.branch)) {
          add('ownership/invalid', 'the active ownership claim needs ownerId, taskId and branch');
        } else if (isText(c.branch) && claim.branch !== c.branch) {
          add('ownership/branch_mismatch', 'ownership claim branch does not equal candidate branch', { claimBranch: claim.branch, branch: c.branch });
        } else if (isText(c.taskId) && claim.taskId !== c.taskId) {
          add('ownership/task_mismatch', 'ownership claim task does not equal candidate taskId');
        } else {
          ownershipClaim = claim;
          if (policy) {
            if (policy.ownership.requiredOwnerId && claim.ownerId !== policy.ownership.requiredOwnerId) {
              add('ownership/owner_mismatch', 'ownership claim owner does not satisfy policy.ownership.requiredOwnerId');
            }
            if (policy.ownership.requiredTaskId && claim.taskId !== policy.ownership.requiredTaskId) {
              add('ownership/task_mismatch', 'ownership claim task does not satisfy policy.ownership.requiredTaskId');
            }
            if (policy.ownership.requiredBranch && claim.branch !== policy.ownership.requiredBranch) {
              add('ownership/branch_mismatch', 'ownership claim branch does not satisfy policy.ownership.requiredBranch');
            }
          }
        }
      }
    }
  }

  // ---- reviews ------------------------------------------------------------
  {
    const reviewsInput = requirements.reviews !== undefined ? requirements.reviews : c.reviews;
    if (policy) {
      if (reviewsInput !== undefined && !Array.isArray(reviewsInput)) {
        add('reviews/invalid', 'reviews must be an array');
      } else {
        const reviews = Array.isArray(reviewsInput) ? reviewsInput : [];
        const indexed = reviews.map((review, index) => ({
          review: isRecord(review) ? review : {}, index,
          atMs: isRecord(review) ? parseNowMs(review.at) : NaN,
        }));
        indexed.sort((a, b) => {
          const aMs = Number.isFinite(a.atMs) ? a.atMs : 0;
          const bMs = Number.isFinite(b.atMs) ? b.atMs : 0;
          return aMs - bMs || a.index - b.index;
        });
        const latestByReviewer = new Map();
        for (const entry of indexed) {
          const reviewerId = entry.review.reviewerId;
          if (!isText(reviewerId)) continue;
          latestByReviewer.set(reviewerId, entry.review);
        }
        const ownerId = ownershipClaim?.ownerId ?? (isText(c.authorId) ? c.authorId : null);
        const approved = new Map();
        for (const [reviewerId, review] of latestByReviewer) {
          if (review.commitSha !== c.commitSha) continue; // stale review: never counts
          const state = review.state;
          if (!LOCAL_CI_REVIEW_STATES.includes(state)) continue;
          if (state === 'approved') {
            if (policy.review.prohibitSelfApproval && ownerId && reviewerId === ownerId) {
              add('reviews/self_approval', 'a candidate owner cannot approve their own candidate', { reviewerId });
              continue;
            }
            approved.set(reviewerId, review);
          } else if (state === 'changes_requested') {
            add('reviews/changes_requested', 'a review requested changes on this exact candidate commit', { reviewerId });
          }
        }
        if (approved.size < policy.review.minimumApprovals) {
          add('reviews/insufficient', `need ${policy.review.minimumApprovals} approving review(s) for the exact commit, got ${approved.size}`, {
            minimumApprovals: policy.review.minimumApprovals, approved: approved.size,
          });
        }
        for (const reviewerId of policy.review.requiredReviewers) {
          if (!approved.has(reviewerId)) {
            add('reviews/required_reviewer_missing', `required reviewer ${reviewerId} has not approved this exact commit`, { reviewerId });
          }
        }
        for (const role of policy.review.requiredRoles) {
          let found = false;
          for (const review of approved.values()) if (review.role === role) { found = true; break; }
          if (!found) add('reviews/required_role_missing', `no approving reviewer holds required role ${role}`, { role });
        }
      }
    }
  }

  // ---- merge authorization ------------------------------------------------
  {
    const authInput = requirements.authorization !== undefined ? requirements.authorization : c.mergeAuthorization;
    if (policy) {
      if (!isRecord(authInput)) {
        add('authorization/missing', 'a structured merge authorization grant is required');
      } else {
        const actorId = authInput.actorId;
        if (!isText(actorId)) add('authorization/invalid', 'authorization.actorId is required');
        if (!isText(authInput.authorizationId)) add('authorization/invalid', 'authorization.authorizationId is required');
        if (authInput.commitSha !== c.commitSha) add('authorization/stale_commit', 'merge authorization is not bound to this exact candidate commit');
        if (authInput.baseSha !== c.baseSha) add('authorization/stale_base', 'merge authorization is not bound to this exact base SHA');
        if (authInput.policyId !== policy.policyId || authInput.policyVersion !== policy.version) {
          add('authorization/policy_mismatch', 'merge authorization is not bound to this policy id and version');
        }
        if (isText(actorId) && ownershipClaim && actorId === ownershipClaim.ownerId && policy.mergeAuthorization.prohibitSelfAuthorization) {
          add('authorization/self_authorization', 'the candidate owner cannot authorize their own merge');
        }
        const actorAllowed = isText(actorId) && (
          policy.mergeAuthorization.authorizedActors.includes(actorId)
          || (isText(authInput.role) && policy.mergeAuthorization.authorizedRoles.includes(authInput.role))
        );
        if (!actorAllowed) {
          add('authorization/unauthorized', 'the merger is not authorised by policy.mergeAuthorization', { actorId: isText(actorId) ? actorId : null });
        }
        if (authInput.expiresAt !== undefined && authInput.expiresAt !== null) {
          const expiresMs = parseNowMs(authInput.expiresAt);
          if (!Number.isFinite(expiresMs)) add('authorization/invalid', 'authorization.expiresAt is not a valid timestamp');
          else if (Number.isFinite(nowMs) && expiresMs <= nowMs) add('authorization/expired', 'the merge authorization has expired');
        }
        if (authInput.issuedAt !== undefined && authInput.issuedAt !== null) {
          const issuedMs = parseNowMs(authInput.issuedAt);
          if (!Number.isFinite(issuedMs)) add('authorization/invalid', 'authorization.issuedAt is not a valid timestamp');
          else if (Number.isFinite(nowMs) && policy.freshness && issuedMs > nowMs + policy.freshness.maxFutureSkewMs) {
            add('authorization/future_dated', 'merge authorization is future-dated');
          }
        }
      }
    }
  }

  // ---- blocking findings --------------------------------------------------
  {
    const list = [];
    if (Array.isArray(c.blockingFindings)) list.push(...c.blockingFindings);
    if (Array.isArray(requirements.blockingFindings)) list.push(...requirements.blockingFindings);
    if (list.length > 0) add('findings/blocking', `${list.length} blocking finding(s) are unresolved`, { count: list.length });
  }

  // ---- evidence records ---------------------------------------------------
  const rawRecords = normaliseEvidenceSet(evidenceInput);
  const accepted = [];
  const acceptedIds = new Set();
  if (!rawRecords) {
    add('evidence/invalid_set', 'evidenceSet must be an array of evidence records or { records: [...] }');
  } else if (rawRecords.length === 0) {
    add('evidence/missing', 'at least one Local CI evidence record is required');
  } else {
    const seenIds = new Set();
    for (let index = 0; index < rawRecords.length; index += 1) {
      const raw = rawRecords[index];
      const before = findings.length;
      try {
        if (!isRecord(raw)) throw new LocalCIGateError('evidence/invalid', 'evidence record must be an object');
        if (!SHA256_RE.test(raw.digest ?? '')) {
          throw new LocalCIGateError('evidence/digest_missing', 'evidence.digest must be sha256:<hex>');
        }
        const recomputed = digestLocalCIEvidence(raw);
        if (raw.digest !== recomputed) {
          throw new LocalCIGateError('evidence/digest_mismatch', 'evidence digest does not match its body');
        }
        const record = normaliseEvidenceRecord(raw, { requireDigest: true });
        if (seenIds.has(record.evidenceId)) {
          add('evidence/duplicate_id', `duplicate evidenceId "${record.evidenceId}" in evidenceSet`);
          continue;
        }
        seenIds.add(record.evidenceId);

        // bindings: every submitted record must match the exact candidate
        // inputs, not just the one we happen to use for coverage.
        if (record.repoId !== c.repoId) add('evidence/repo_mismatch', 'evidence repoId does not equal the candidate repoId', { evidenceId: record.evidenceId });
        if (record.branch !== c.branch) add('evidence/branch_mismatch', 'evidence branch does not equal the candidate branch', { evidenceId: record.evidenceId });
        if (record.commitSha !== c.commitSha) add('evidence/commit_mismatch', 'evidence commitSha does not equal the candidate commitSha', { evidenceId: record.evidenceId });
        if (record.treeHash !== c.treeHash) add('evidence/tree_mismatch', 'evidence treeHash does not equal the candidate treeHash', { evidenceId: record.evidenceId });
        if (record.baseSha !== c.baseSha) add('evidence/base_mismatch', 'evidence baseSha does not equal the candidate baseSha', { evidenceId: record.evidenceId });
        if ((record.candidateId ?? null) !== (c.candidateId ?? null)) add('evidence/candidate_mismatch', 'evidence candidateId does not equal the candidate candidateId', { evidenceId: record.evidenceId });
        if ((record.mergeTrainId ?? null) !== (c.mergeTrainId ?? null)) add('evidence/train_mismatch', 'evidence mergeTrainId does not equal the candidate mergeTrainId', { evidenceId: record.evidenceId });
        if (!sameJson(record.configHashes, c.configHashes)) add('evidence/config_mismatch', 'evidence configHashes do not equal the candidate config hashes', { evidenceId: record.evidenceId });
        if (!sameJson(record.lockfileHashes, c.lockfileHashes)) add('evidence/lockfile_mismatch', 'evidence lockfileHashes do not equal the candidate lockfile hashes', { evidenceId: record.evidenceId });
        if (!sameJson(record.runtimeVersions, c.runtimeVersions)) add('evidence/runtime_mismatch', 'evidence runtimeVersions do not equal the candidate runtime versions', { evidenceId: record.evidenceId });
        if (!sameJson(record.toolchainVersions, c.toolchainVersions ?? {})) add('evidence/toolchain_mismatch', 'evidence toolchainVersions do not equal the candidate toolchain versions', { evidenceId: record.evidenceId });
        if (policy) {
          if (record.policyId !== policy.policyId || record.policyVersion !== policy.version) {
            add('evidence/policy_mismatch', 'evidence policyId/policyVersion do not equal the gate policy', { evidenceId: record.evidenceId });
          }
        }

        // freshness
        if (Number.isFinite(nowMs) && policy) {
          const endedMs = Date.parse(record.endedAt);
          if (endedMs > nowMs + policy.freshness.maxFutureSkewMs) {
            add('evidence/future_dated', 'evidence endedAt is in the future beyond the allowed clock skew', { evidenceId: record.evidenceId });
          }
          if (nowMs - endedMs > policy.freshness.maxEvidenceAgeMs) {
            add('evidence/stale', 'evidence is older than policy.freshness.maxEvidenceAgeMs', {
              evidenceId: record.evidenceId, endedAt: record.endedAt, maxEvidenceAgeMs: policy.freshness.maxEvidenceAgeMs,
            });
          }
        }

        // outcomes and checks
        if (record.outcomes.fail > 0) {
          add('evidence/outcomes_failed', 'evidence outcomes report failures', { evidenceId: record.evidenceId, outcomes: record.outcomes });
        }
        for (const check of record.checks) {
          if (check.status === 'fail') {
            add('evidence/check_failed', `check ${check.category}:${check.id} failed`, { evidenceId: record.evidenceId, checkId: check.id, category: check.category });
          } else if (check.status === 'skip' && check.mandatory) {
            add('evidence/mandatory_skipped', `mandatory check ${check.category}:${check.id} was skipped and can never pass`, { evidenceId: record.evidenceId, checkId: check.id, category: check.category });
          }
        }
        if (Array.isArray(record.blockingFindings) && record.blockingFindings.length > 0) {
          add('evidence/blocking_findings', 'evidence carries unresolved blocking findings', { evidenceId: record.evidenceId, count: record.blockingFindings.length });
        }

        // artifact / log digest verification (when an observer supplied hashes)
        if (requirements.observedArtifactHashes !== undefined) {
          if (!sameJson(record.artifactHashes, requirements.observedArtifactHashes)) {
            add('evidence/artifact_digest_mismatch', 'artifact hashes do not match the independently observed artifact hashes', { evidenceId: record.evidenceId });
          }
        }
        if (requirements.observedLogDigest !== undefined && record.logDigest !== requirements.observedLogDigest) {
          add('evidence/log_digest_mismatch', 'log digest does not match the independently observed log digest', { evidenceId: record.evidenceId });
        }

        if (findings.length === before) accepted.push(record);
      } catch (error) {
        add(
          error instanceof LocalCIGateError ? error.code : 'evidence/invalid',
          error instanceof Error ? error.message : String(error),
          { index, evidenceId: isRecord(raw) && isText(raw.evidenceId) ? raw.evidenceId : null },
        );
      }
    }
  }

  // ---- required coverage (tests / security / arch per architecture) ------
  const coverage = {};
  if (policy && accepted.length > 0) {
    const architectures = policy.requiredArchitectures.length > 0 ? policy.requiredArchitectures : [null];
    for (const architecture of architectures) {
      const pool = architecture === null ? accepted : accepted.filter((record) => record.architecture === architecture);
      coverage[architecture ?? '*'] = { evidence: pool.length, tests: {}, security: {}, architecture: {} };
      if (architecture !== null && pool.length === 0) {
        add('evidence/architecture_missing', `no valid evidence was produced on required architecture ${architecture}`, { architecture });
      }
      const groups = [
        ['requiredTests', 'test', policy.requiredTests, 'evidence/required_test_missing', 'tests'],
        ['requiredSecurityChecks', 'security', policy.requiredSecurityChecks, 'evidence/required_security_missing', 'security'],
        ['requiredArchitectureChecks', 'architecture', policy.requiredArchitectureChecks, 'evidence/required_architecture_check_missing', 'architecture'],
      ];
      for (const [, category, requiredIds, code, bucket] of groups) {
        for (const checkId of requiredIds) {
          const passed = pool.some((record) => record.checks.some((check) => check.category === category && check.id === checkId && check.status === 'pass'));
          coverage[architecture ?? '*'][bucket][checkId] = passed;
          if (!passed) {
            add(code, `required ${category} check "${checkId}" has no passing evidence${architecture === null ? '' : ` on ${architecture}`}`, {
              checkId, category, ...(architecture === null ? {} : { architecture }),
            });
          }
        }
      }
    }
    for (const suiteId of policy.requiredSuites) {
      if (!accepted.some((record) => record.suiteId === suiteId)) {
        add('evidence/required_suite_missing', `no valid evidence exists for required suite ${suiteId}`, { suiteId });
      }
    }
  }

  // ---- policy pins --------------------------------------------------------
  if (policy) {
    for (const [name, version] of Object.entries(policy.requiredRuntimeVersions)) {
      if (!isRecord(c.runtimeVersions) || c.runtimeVersions[name] !== version) {
        add('candidate/runtime_policy_mismatch', `candidate runtime ${name} must equal the policy pin ${version}`, { name, expected: version, actual: isRecord(c.runtimeVersions) ? c.runtimeVersions[name] ?? null : null });
      }
    }
    for (const [name, version] of Object.entries(policy.requiredToolchainVersions)) {
      if (!isRecord(c.toolchainVersions) || c.toolchainVersions[name] !== version) {
        add('candidate/toolchain_policy_mismatch', `candidate toolchain ${name} must equal the policy pin ${version}`, { name, expected: version, actual: isRecord(c.toolchainVersions) ? c.toolchainVersions[name] ?? null : null });
      }
    }
    for (const [name, expected] of Object.entries(policy.expectedConfigHashes)) {
      if (!isRecord(c.configHashes) || c.configHashes[name] !== expected) {
        add('candidate/config_policy_mismatch', `candidate config hash ${name} does not equal the policy pin`, { name });
      }
    }
    for (const [name, expected] of Object.entries(policy.expectedLockfileHashes)) {
      if (!isRecord(c.lockfileHashes) || c.lockfileHashes[name] !== expected) {
        add('candidate/lockfile_policy_mismatch', `candidate lockfile hash ${name} does not equal the policy pin`, { name });
      }
    }
  }

  // ---- binding / decision ------------------------------------------------
  const evidenceDigest = localCISha256((Array.isArray(rawRecords) ? rawRecords : [])
    .map((record) => (isRecord(record) && isText(record.digest) ? record.digest : null))
    .filter(Boolean).sort());
  const policyDigest = policy ? localCISha256(policy) : null;

  let binding = null;
  let bindingDigest = null;
  if (candidateOk && policy) {
    binding = {
      repoId: c.repoId,
      branch: c.branch,
      candidateId: c.candidateId,
      mergeTrainId: c.mergeTrainId ?? null,
      commitSha: c.commitSha,
      treeHash: c.treeHash,
      baseSha: c.baseSha,
      targetTipSha: c.targetTipSha ?? null,
      configDigest: localCISha256(c.configHashes ?? null),
      lockfileDigest: localCISha256(c.lockfileHashes ?? null),
      runtimeDigest: localCISha256(c.runtimeVersions ?? null),
      toolchainDigest: localCISha256(c.toolchainVersions ?? {}),
      policyDigest,
      evidenceDigest,
      suites: [...new Set(accepted.map((record) => record.suiteId))].sort(),
      architectures: [...new Set(accepted.map((record) => record.architecture))].sort(),
    };
    bindingDigest = localCISha256(binding);
  }

  const allowed = findings.length === 0;
  return deepFreeze({
    schema: LOCAL_CI_DECISION_SCHEMA,
    version: LOCAL_CI_VERSION,
    decision: allowed ? 'pass' : 'reject',
    allowed,
    code: allowed ? 'local_ci_merge_gate/passed' : 'local_ci_merge_gate/rejected',
    candidateId: isText(c.candidateId) ? c.candidateId : null,
    evaluatedAt: Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : null,
    findings: findings.map(freezeFinding),
    findingCodes: [...new Set(findings.map((finding) => finding.code))].sort(),
    policyDigest,
    candidateDigest: isRecord(candidate) ? localCISha256(candidate) : null,
    evidenceDigest,
    acceptedEvidenceIds: accepted.map((record) => record.evidenceId).sort(),
    coverage: deepFreeze(coverage),
    binding,
    bindingDigest,
  });
}

/**
 * Verify that a previous pass decision is still the exact same binding for
 * these inputs and clock. Re-evaluates deterministically; returns
 * `{ holds, decision }`. Useful before an atomic ref update (no TOCTOU).
 */
export function verifyLocalCIMergeGateDecision(decision, input) {
  if (!isRecord(decision) || decision.schema !== LOCAL_CI_DECISION_SCHEMA || decision.decision !== 'pass' || decision.allowed !== true) {
    return { holds: false, reason: 'gate_decision_not_pass', decision: null };
  }
  const fresh = evaluateLocalCIMergeGate(input);
  const holds = fresh.decision === 'pass' && fresh.bindingDigest !== null && fresh.bindingDigest === decision.bindingDigest;
  return { holds, reason: holds ? null : 'gate_decision_changed_or_binding_mismatch', decision: fresh };
}

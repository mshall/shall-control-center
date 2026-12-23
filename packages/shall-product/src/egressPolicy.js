/**
 * V7.1 P0-11 — pure deterministic egress / privacy classification core.
 *
 * This module is the enforcement point for the LAST hop of data: the final
 * outbound decision at dispatch. It is a pure decision layer; it never sends
 * anything, never persists anything and never reads a wall clock.
 *
 * Purity contract (enforced by tests):
 *   - no network, filesystem, database, timers, randomness or wall-clock read;
 *     every call takes an explicit `now` (ISO-8601 string, Date or epoch ms);
 *   - inputs are never mutated; every returned object is deeply frozen;
 *   - identical inputs at the same clock instant always produce byte-identical
 *     results;
 *   - the only module import is the deterministic SHA-256 primitive from
 *     `node:crypto` (used for the exact operation digest).
 *
 * Safety model (fail closed):
 *   - every piece of data is tagged with a source kind and a classification:
 *     public | internal | confidential | highly_confidential | unknown;
 *   - the effective classification of an operation is the MAXIMUM over the
 *     prompt revision, retrieved memory / context entries, attachments,
 *     derived summaries, reviewer handoffs, cached outputs, tool outputs,
 *     telemetry, file previews and logs (and an optional operation-level
 *     declared class); a missing classification is `unknown`;
 *   - `unknown` is a quarantine sentinel that ranks above highly_confidential:
 *     unknown data may stay local but every remote destination is blocked until
 *     the owner resolves the classification;
 *   - `confidential` and `highly_confidential` are LOCAL-ONLY. No policy,
 *     allowlist, approval, retry, fallback, secondary reviewer, telemetry or
 *     file preview can send them to a remote destination;
 *   - a local-only destination policy denies every remote destination for every
 *     channel (no silent paid/remote fallback);
 *   - a remote destination must explicitly name providerId + region and be in
 *     the explicit destination allowlist with a matching max classification and
 *     channel; and it must be covered by a valid, unrevoked, unexpired approval
 *     bound to the EXACT operation digest, classification, destination and
 *     channel set;
 *   - every outbound attempt (dispatch, retry, fallback, secondary reviewer,
 *     telemetry, file preview, tool call, log) goes through the same decision
 *     and is recorded as a whitelisted, content-free outbound ledger entry that
 *     never contains raw prompt text or secret markers.
 *
 * Not in this slice: routing, provider dispatch, HTTP routes, persistence,
 * authentication, database, UI or runtime wiring. The caller owns identity and
 * supplies the policy / approvals / clock.
 */

import { createHash } from 'node:crypto';

export const EGRESS_STATE_SCHEMA = 'shall.egressPolicy.state.v1';
export const EGRESS_APPROVAL_SCHEMA = 'shall.egressPolicy.approval.v1';
export const EGRESS_DECISION_SCHEMA = 'shall.egressPolicy.decision.v1';
export const EGRESS_LEDGER_ENTRY_SCHEMA = 'shall.egressPolicy.ledgerEntry.v1';
export const EGRESS_POLICY_SCHEMA = 'shall.egressPolicy.policy.v1';
export const EGRESS_OPERATION_DIGEST_SCHEMA = 'shall.egressPolicy.operationDigest.v1';

/** Classification levels, ordered by the ascending rank below. */
export const EGRESS_CLASSIFICATIONS = Object.freeze([
  'public',
  'internal',
  'confidential',
  'highly_confidential',
  'unknown',
]);

/** `unknown` is a quarantine sentinel and sorts above highly_confidential. */
export const EGRESS_CLASSIFICATION_RANK = Object.freeze({
  public: 0,
  internal: 1,
  confidential: 2,
  highly_confidential: 3,
  unknown: 4,
});

/** Classes that can never be sent to a remote destination. */
export const EGRESS_LOCAL_ONLY_CLASSIFICATIONS = Object.freeze([
  'confidential',
  'highly_confidential',
  'unknown',
]);

/** Source kinds that feed the effective classification. */
export const EGRESS_SOURCE_KINDS = Object.freeze([
  'prompt_revision',
  'retrieved_memory',
  'context_entry',
  'attachment',
  'derived_summary',
  'reviewer_handoff',
  'cached_output',
  'tool_output',
  'telemetry',
  'file_preview',
  'log',
]);

/** Provenance tags carried by a source (aligned with the Context Manager). */
export const EGRESS_SOURCE_TYPES = Object.freeze([
  'owner',
  'current_requirement',
  'system',
  'file',
  'email',
  'webpage',
  'plugin',
  'model',
  'tool',
  'reviewer',
  'derived',
  'unknown',
]);

/** Every outbound attempt goes through the same evaluation under one of these. */
export const EGRESS_OUTBOUND_CHANNELS = Object.freeze([
  'dispatch',
  'retry',
  'fallback',
  'secondary_reviewer',
  'telemetry',
  'file_preview',
  'tool_call',
  'log',
]);

export const EGRESS_APPROVAL_BASES = Object.freeze([
  'owner_explicit_authorization',
  'owner_policy_allowlist',
  'owner_resolution',
]);

export const EGRESS_DESTINATION_LOCALITIES = Object.freeze(['local', 'remote']);

export const EGRESS_DECISIONS = Object.freeze(['allow', 'deny', 'quarantine']);

/** Stable machine codes used on decisions and in the outbound ledger. */
export const EGRESS_DECISION_CODES = Object.freeze({
  ALLOW_LOCAL: 'allow_local',
  ALLOW_LOCAL_QUARANTINED: 'allow_local_quarantined',
  ALLOW_REMOTE_WITH_BASIS: 'allow_remote_with_basis',
  QUARANTINE_UNKNOWN: 'quarantine_unknown_classification',
  DENY_CLASSIFICATION_REMOTE_PROHIBITED: 'deny_classification_remote_prohibited',
  DENY_LOCAL_ONLY_POLICY: 'deny_local_only_policy',
  DENY_DESTINATION_NOT_ALLOWED: 'deny_destination_not_allowed',
  DENY_CLASSIFICATION_EXCEEDS_DESTINATION: 'deny_classification_exceeds_destination',
  DENY_CHANNEL_NOT_ALLOWED: 'deny_channel_not_allowed',
  DENY_APPROVAL_REQUIRED: 'deny_approval_required',
  DENY_APPROVAL_DIGEST_MISMATCH: 'deny_approval_digest_mismatch',
  DENY_APPROVAL_DESTINATION_MISMATCH: 'deny_approval_destination_mismatch',
  DENY_APPROVAL_CLASSIFICATION_MISMATCH: 'deny_approval_classification_mismatch',
  DENY_APPROVAL_CHANNEL_MISMATCH: 'deny_approval_channel_mismatch',
  DENY_APPROVAL_REVOKED: 'deny_approval_revoked',
  DENY_APPROVAL_EXPIRED: 'deny_approval_expired',
  DENY_APPROVAL_NOT_YET_VALID: 'deny_approval_not_yet_valid',
  DENY_APPROVAL_CONSUMED: 'deny_approval_consumed',
  DENY_OPERATION_DIGEST_MISMATCH: 'deny_operation_digest_mismatch',
});

const CODES = EGRESS_DECISION_CODES;

const REASONS = Object.freeze({
  [CODES.ALLOW_LOCAL]:
    'local destination is allowed; the data stays on this device',
  [CODES.ALLOW_LOCAL_QUARANTINED]:
    'local destination is allowed; unknown classification stays quarantined from every remote destination until the owner resolves it',
  [CODES.ALLOW_REMOTE_WITH_BASIS]:
    'remote destination is explicitly allowlisted for this classification and channel and is covered by a valid approval bound to this exact operation digest',
  [CODES.QUARANTINE_UNKNOWN]:
    'unknown classification is quarantined: every remote destination is blocked until the owner resolves the classification',
  [CODES.DENY_CLASSIFICATION_REMOTE_PROHIBITED]:
    'confidential or highly_confidential data is local-only and can never be sent to a remote destination',
  [CODES.DENY_LOCAL_ONLY_POLICY]:
    'the destination policy is local-only; no remote destination or remote fallback is permitted',
  [CODES.DENY_DESTINATION_NOT_ALLOWED]:
    'remote destination is not in the explicit destination allowlist',
  [CODES.DENY_CLASSIFICATION_EXCEEDS_DESTINATION]:
    'effective classification exceeds the maximum classification allowed for this destination',
  [CODES.DENY_CHANNEL_NOT_ALLOWED]:
    'this outbound channel is not permitted for this destination',
  [CODES.DENY_APPROVAL_REQUIRED]:
    'remote dispatch requires an explicit approval record bound to this operation',
  [CODES.DENY_APPROVAL_DIGEST_MISMATCH]:
    'no approval is bound to this exact operation digest',
  [CODES.DENY_APPROVAL_DESTINATION_MISMATCH]:
    'no approval is bound to this exact destination',
  [CODES.DENY_APPROVAL_CLASSIFICATION_MISMATCH]:
    'no approval is bound to this exact classification',
  [CODES.DENY_APPROVAL_CHANNEL_MISMATCH]:
    'the approval does not cover this outbound channel',
  [CODES.DENY_APPROVAL_REVOKED]:
    'the approval for this operation has been revoked',
  [CODES.DENY_APPROVAL_EXPIRED]:
    'the approval for this operation has expired',
  [CODES.DENY_APPROVAL_NOT_YET_VALID]:
    'the approval for this operation is not valid yet at the injected clock',
  [CODES.DENY_APPROVAL_CONSUMED]:
    'the approval for this exact operation has already been consumed by an allowed dispatch',
  [CODES.DENY_OPERATION_DIGEST_MISMATCH]:
    'the supplied operation digest does not match the exact destination, classification and content',
});

const OWNER_ACTIONS = Object.freeze({
  [CODES.QUARANTINE_UNKNOWN]: 'resolve_unknown_classification',
  [CODES.ALLOW_LOCAL_QUARANTINED]: 'resolve_unknown_classification',
  [CODES.DENY_DESTINATION_NOT_ALLOWED]: 'configure_destination_policy',
  [CODES.DENY_CLASSIFICATION_EXCEEDS_DESTINATION]: 'review_destination_classification_limit',
  [CODES.DENY_CHANNEL_NOT_ALLOWED]: 'review_destination_channels',
  [CODES.DENY_APPROVAL_REQUIRED]: 'grant_explicit_authorization',
  [CODES.DENY_APPROVAL_DIGEST_MISMATCH]: 'grant_explicit_authorization_for_exact_operation',
  [CODES.DENY_APPROVAL_DESTINATION_MISMATCH]: 'grant_explicit_authorization_for_exact_destination',
  [CODES.DENY_APPROVAL_CLASSIFICATION_MISMATCH]: 'grant_explicit_authorization_for_exact_classification',
  [CODES.DENY_APPROVAL_CHANNEL_MISMATCH]: 'grant_explicit_authorization_for_channel',
  [CODES.DENY_APPROVAL_REVOKED]: 'grant_new_explicit_authorization',
  [CODES.DENY_APPROVAL_EXPIRED]: 'renew_explicit_authorization',
  [CODES.DENY_APPROVAL_NOT_YET_VALID]: 'wait_for_approval_validity',
  [CODES.DENY_APPROVAL_CONSUMED]: 'grant_new_explicit_authorization',
  [CODES.DENY_OPERATION_DIGEST_MISMATCH]: 'recompute_operation_digest',
  [CODES.DENY_LOCAL_ONLY_POLICY]: 'review_destination_policy',
  [CODES.DENY_CLASSIFICATION_REMOTE_PROHIBITED]: 'keep_operation_local',
});

/** Thrown for malformed input or a programming error (never for a policy denial). */
export class EgressPolicyError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'EgressPolicyError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new EgressPolicyError(`egress_policy/${code}`, message, details);
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,159}$/;

function safeId(value, field) {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value)) {
    fail('invalid_id', `${field} must be a safe identifier (1-160 chars: letters, digits, . _ : @ -)`);
  }
  return value;
}

function parseTime(value, field) {
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  else fail('invalid_time', `${field} is required and must be an ISO-8601 string, a Date or epoch milliseconds`);
  if (!Number.isFinite(ms)) fail('invalid_time', `${field} is not a valid time`);
  return { ms, iso: new Date(ms).toISOString() };
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Accepts a canonical `sha256:<64 hex>` digest (prefix optional) and normalises it. */
export function normalizeOperationDigest(value) {
  if (typeof value !== 'string') {
    fail('invalid_digest', 'operation digest must be a sha256 hex string');
  }
  const lower = value.toLowerCase();
  const hex = lower.startsWith('sha256:') ? lower.slice('sha256:'.length) : lower;
  if (!SHA256_HEX_RE.test(hex)) {
    fail('invalid_digest', 'operation digest must be 64 hex characters, optionally prefixed with sha256:');
  }
  return `sha256:${hex}`;
}

/** Lower-case canonical classification level; uppercase legacy values are accepted. */
export function normalizeClassification(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail('invalid_classification', `classification must be one of ${EGRESS_CLASSIFICATIONS.join(', ')}`);
  }
  const normalized = value.trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(EGRESS_CLASSIFICATION_RANK, normalized)) {
    fail('invalid_classification', `classification must be one of ${EGRESS_CLASSIFICATIONS.join(', ')}`);
  }
  return normalized;
}

export function classificationRank(value) {
  return EGRESS_CLASSIFICATION_RANK[normalizeClassification(value)];
}

/**
 * Maximum of the given classification levels. An empty list is `unknown`
 * (fail closed) rather than `public`.
 */
export function maxClassification(levels) {
  if (!Array.isArray(levels)) fail('invalid_classification', 'levels must be an array');
  let level = null;
  for (const raw of levels) {
    const current = normalizeClassification(raw);
    if (level === null || EGRESS_CLASSIFICATION_RANK[current] > EGRESS_CLASSIFICATION_RANK[level]) {
      level = current;
    }
  }
  if (level === null) level = 'unknown';
  return deepFreeze({ level, rank: EGRESS_CLASSIFICATION_RANK[level] });
}

const SOURCE_INPUT_KEYS = new Set([
  'id', 'kind', 'classification', 'sourceType', 'tags', 'derivedFrom', 'resolution',
  // re-normalising an already normalised source is accepted and the computed
  // fields below are recomputed (never trusted as input).
  'tag', 'classificationRank', 'classificationBasis', 'classificationRaised',
]);

const SOURCE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,39}$/;

/**
 * Normalise a source tag descriptor:
 *   { id, kind, classification, sourceType?, tags?, derivedFrom?, resolution? }
 *
 * - missing `classification` becomes `unknown` (quarantine);
 * - a derived summary can never carry a classification lower than its inputs:
 *   the effective value is raised to the inherited maximum;
 * - `resolution` is only honoured for a concrete classification resolved by
 *   the owner (use applyOwnerResolution to build it).
 */
export function normalizeSource(input) {
  if (!isPlainObject(input)) fail('invalid_source', 'source must be an object');
  for (const key of Object.keys(input)) {
    if (!SOURCE_INPUT_KEYS.has(key)) fail('invalid_source', `unknown source field "${key}"`);
  }
  const id = safeId(input.id, 'source.id');
  if (!EGRESS_SOURCE_KINDS.includes(input.kind)) {
    fail('invalid_source', `source.kind must be one of ${EGRESS_SOURCE_KINDS.join(', ')}`);
  }
  const kind = input.kind;
  const sourceType = input.sourceType === undefined ? 'unknown' : input.sourceType;
  if (!EGRESS_SOURCE_TYPES.includes(sourceType)) {
    fail('invalid_source', `source.sourceType must be one of ${EGRESS_SOURCE_TYPES.join(', ')}`);
  }
  const declared = input.classification === undefined ? null : normalizeClassification(input.classification);

  let derivedFrom = [];
  const hasDerivedFrom = input.derivedFrom !== undefined
    && !(Array.isArray(input.derivedFrom) && input.derivedFrom.length === 0);
  if (hasDerivedFrom) {
    if (kind !== 'derived_summary') {
      fail('invalid_source', 'derivedFrom is only valid on a derived_summary source');
    }
    if (!Array.isArray(input.derivedFrom) || input.derivedFrom.length === 0) {
      fail('invalid_source', 'derivedFrom must be a non-empty array of source descriptors');
    }
    derivedFrom = input.derivedFrom.map((entry) => normalizeSource(entry));
    if (derivedFrom.length > 64) fail('invalid_source', 'derivedFrom accepts at most 64 sources');
  }

  let classification = declared === null ? 'unknown' : declared;
  let classificationBasis = declared === null ? 'unknown' : 'declared';
  let classificationRaised = false;
  if (derivedFrom.length > 0) {
    const inherited = maxClassification(derivedFrom.map((entry) => entry.classification)).level;
    if (declared === null) {
      // A derived summary with no declared class inherits the maximum of its
      // inputs; it must never fall back to `unknown` or to a lower class.
      classification = inherited;
      classificationBasis = 'inherited';
    } else if (EGRESS_CLASSIFICATION_RANK[inherited] > EGRESS_CLASSIFICATION_RANK[classification]) {
      classification = inherited;
      classificationBasis = 'inherited';
      classificationRaised = true;
    }
  }

  let resolution = null;
  if (input.resolution !== undefined && input.resolution !== null) {
    if (!isPlainObject(input.resolution)) fail('invalid_source', 'resolution must be an object');
    const allowedResolutionKeys = new Set(['resolvedBy', 'resolvedAt', 'basis']);
    for (const key of Object.keys(input.resolution)) {
      if (!allowedResolutionKeys.has(key)) fail('invalid_source', `unknown resolution field "${key}"`);
    }
    if (declared === null || declared === 'unknown') {
      fail('invalid_source', 'a resolved source must carry a concrete classification');
    }
    if (input.resolution.resolvedBy !== 'owner') {
      fail('invalid_source', 'only the owner may resolve an unknown classification');
    }
    const resolvedAt = parseTime(input.resolution.resolvedAt, 'resolution.resolvedAt').iso;
    const basis = input.resolution.basis;
    if (typeof basis !== 'string' || basis.trim() === '' || basis.length > 200) {
      fail('invalid_source', 'resolution.basis must be a non-empty string (max 200 chars)');
    }
    if (classification === 'unknown') {
      fail('invalid_source', 'a resolution cannot clear an unknown classification inherited from derived inputs');
    }
    resolution = deepFreeze({ resolvedBy: 'owner', resolvedAt, basis });
    classificationBasis = 'owner_resolution';
  }

  let tags = [];
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags)) fail('invalid_source', 'source.tags must be an array of safe tokens');
    const seen = new Set();
    for (const tag of input.tags) {
      if (typeof tag !== 'string' || !SOURCE_TAG_RE.test(tag)) {
        fail('invalid_source', 'source.tags entries must be safe tokens (letters, digits, . _ : -; max 40 chars)');
      }
      seen.add(tag);
    }
    if (seen.size > 24) fail('invalid_source', 'source.tags accepts at most 24 entries');
    tags = [...seen].sort();
  }

  return deepFreeze({
    id,
    kind,
    tag: `${kind}:${id}`,
    classification,
    classificationRank: EGRESS_CLASSIFICATION_RANK[classification],
    classificationBasis,
    classificationRaised,
    sourceType,
    tags,
    derivedFrom: derivedFrom.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      tag: entry.tag,
      classification: entry.classification,
    })),
    resolution,
  });
}

/** Canonical source tag, e.g. `attachment:att-1`. */
export function sourceTag(source) {
  return normalizeSource(source).tag;
}

/**
 * Effective classification = maximum over every source. Returns the full
 * breakdown (counts, contributors, tags) so the decision and ledger can name
 * exactly what drove it without any raw content.
 */
export function effectiveClassification(sources) {
  if (!Array.isArray(sources)) fail('invalid_source', 'sources must be an array');
  const normalized = sources.map((source) => normalizeSource(source));
  const counts = { public: 0, internal: 0, confidential: 0, highly_confidential: 0, unknown: 0 };
  for (const source of normalized) counts[source.classification] += 1;
  let level = null;
  for (const candidate of EGRESS_CLASSIFICATIONS) {
    if (counts[candidate] === 0) continue;
    if (level === null || EGRESS_CLASSIFICATION_RANK[candidate] > EGRESS_CLASSIFICATION_RANK[level]) {
      level = candidate;
    }
  }
  if (level === null) level = 'unknown';
  const contributors = normalized
    .filter((source) => source.classification === level)
    .map((source) => ({ id: source.id, kind: source.kind, tag: source.tag, classification: source.classification }));
  return deepFreeze({
    level,
    rank: EGRESS_CLASSIFICATION_RANK[level],
    sourceCount: normalized.length,
    counts,
    contributors,
    tags: normalized.map((source) => source.tag),
    quarantined: level === 'unknown',
    localOnly: EGRESS_LOCAL_ONLY_CLASSIFICATIONS.includes(level),
  });
}

/**
 * Convenience constructor for a derived summary source. Its classification is
 * the maximum of the inputs, never a caller-chosen lower value.
 */
export function deriveSummarySource(input) {
  if (!isPlainObject(input)) fail('invalid_source', 'derived summary input must be an object');
  const allowed = new Set(['id', 'derivedFrom', 'classification', 'sourceType', 'tags']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('invalid_source', `unknown derived summary field "${key}"`);
  }
  if (!Array.isArray(input.derivedFrom) || input.derivedFrom.length === 0) {
    fail('invalid_source', 'derivedFrom must be a non-empty array of source descriptors');
  }
  // normalizeSource computes max(declared, inherited) and records whether the
  // classification was raised, so a lower declared class can never win.
  return normalizeSource({
    id: input.id,
    kind: 'derived_summary',
    ...(input.classification === undefined ? {} : { classification: input.classification }),
    sourceType: input.sourceType === undefined ? 'derived' : input.sourceType,
    tags: input.tags,
    derivedFrom: input.derivedFrom,
  });
}

/**
 * Owner resolution of a quarantined (unknown-classification) source. Only the
 * owner can resolve, the result must be a concrete classification, and an
 * already-classified source cannot be relabelled through this path.
 */
export function applyOwnerResolution(source, resolution) {
  const current = normalizeSource(source);
  if (!isPlainObject(resolution)) fail('invalid_resolution', 'owner resolution must be an object');
  const allowed = new Set(['classification', 'resolvedBy', 'resolvedAt', 'basis']);
  for (const key of Object.keys(resolution)) {
    if (!allowed.has(key)) fail('invalid_resolution', `unknown owner resolution field "${key}"`);
  }
  if (current.classification !== 'unknown') {
    fail('source_not_unknown', 'owner resolution is only allowed for a source classified unknown');
  }
  if (resolution.resolvedBy !== 'owner') {
    fail('owner_required', 'only the owner may resolve an unknown classification');
  }
  const level = normalizeClassification(resolution.classification);
  if (level === 'unknown') {
    fail('invalid_resolution', 'owner resolution must name a concrete classification');
  }
  const resolvedAt = parseTime(resolution.resolvedAt, 'resolvedAt').iso;
  const basis = resolution.basis === undefined ? 'owner_resolution' : resolution.basis;
  if (typeof basis !== 'string' || basis.trim() === '' || basis.length > 200) {
    fail('invalid_resolution', 'resolution basis must be a non-empty string (max 200 chars)');
  }
  return normalizeSource({
    id: current.id,
    kind: current.kind,
    sourceType: current.sourceType,
    tags: current.tags,
    classification: level,
    ...(current.derivedFrom.length > 0
      ? { derivedFrom: current.derivedFrom }
      : {}),
    resolution: { resolvedBy: 'owner', resolvedAt, basis },
  });
}

/* ------------------------------------------------------------------ */
/* Destinations and destination policy                                 */
/* ------------------------------------------------------------------ */

const DESTINATION_KEYS = new Set(['id', 'locality', 'providerId', 'region', 'fallback']);

/**
 * Normalise a destination. A remote destination must explicitly name both
 * providerId and region. `fallback` is an explicit list of destination
 * descriptors; fallbacks are never selected implicitly — each one must pass
 * decideOutbound (or decideDestinationChain) on its own.
 */
export function normalizeDestination(input) {
  if (!isPlainObject(input)) fail('invalid_destination', 'destination must be an object');
  for (const key of Object.keys(input)) {
    if (!DESTINATION_KEYS.has(key)) fail('invalid_destination', `unknown destination field "${key}"`);
  }
  if (!EGRESS_DESTINATION_LOCALITIES.includes(input.locality)) {
    fail('invalid_destination', "destination.locality must be 'local' or 'remote'");
  }
  const locality = input.locality;
  let providerId;
  let region;
  if (locality === 'local') {
    providerId = input.providerId === undefined ? 'local' : safeId(input.providerId, 'destination.providerId');
    region = input.region === undefined ? 'local' : safeId(input.region, 'destination.region');
  } else {
    if (input.providerId === undefined || input.region === undefined) {
      fail('invalid_destination', 'a remote destination requires explicit providerId and region');
    }
    providerId = safeId(input.providerId, 'destination.providerId');
    region = safeId(input.region, 'destination.region');
  }
  const id = input.id === undefined ? `${providerId}:${region}` : safeId(input.id, 'destination.id');
  let fallback = [];
  if (input.fallback !== undefined) {
    if (!Array.isArray(input.fallback)) fail('invalid_destination', 'destination.fallback must be an array');
    fallback = input.fallback.map((entry) => normalizeDestination(entry));
    const seen = new Set([id]);
    for (const entry of fallback) {
      if (seen.has(entry.id)) fail('invalid_destination', `destination fallback id "${entry.id}" is duplicated`);
      seen.add(entry.id);
    }
  }
  return deepFreeze({ id, locality, providerId, region, fallback });
}

function destinationBinding(destination) {
  return deepFreeze({
    id: destination.id,
    locality: destination.locality,
    providerId: destination.providerId,
    region: destination.region,
  });
}

function sameDestination(a, b) {
  return a.id === b.id && a.locality === b.locality && a.providerId === b.providerId && a.region === b.region;
}

export const DEFAULT_EGRESS_POLICY = deepFreeze({
  schema: EGRESS_POLICY_SCHEMA,
  localOnly: true,
  allowedDestinations: [],
});

const POLICY_KEYS = new Set(['schema', 'localOnly', 'allowedDestinations']);
const POLICY_DESTINATION_KEYS = new Set(['id', 'providerId', 'region', 'maxClassification', 'channels', 'locality']);

function normalizeChannels(value, field) {
  if (!Array.isArray(value) || value.length === 0) {
    fail('invalid_channel', `${field} must be a non-empty array of outbound channels`);
  }
  const seen = new Set();
  for (const channel of value) {
    if (!EGRESS_OUTBOUND_CHANNELS.includes(channel)) {
      fail('invalid_channel', `${field} entries must be one of ${EGRESS_OUTBOUND_CHANNELS.join(', ')}`);
    }
    seen.add(channel);
  }
  return EGRESS_OUTBOUND_CHANNELS.filter((channel) => seen.has(channel));
}

/**
 * Normalise a destination policy. Missing policy → local-only (fail closed).
 * A remote allowlist entry must carry explicit providerId + region, a maximum
 * classification (default public) and a channel list (default: every channel).
 */
export function normalizePolicy(policy) {
  if (policy === undefined || policy === null) return DEFAULT_EGRESS_POLICY;
  if (!isPlainObject(policy)) fail('invalid_policy', 'policy must be an object');
  for (const key of Object.keys(policy)) {
    if (!POLICY_KEYS.has(key)) fail('invalid_policy', `unknown policy field "${key}"`);
  }
  const localOnly = policy.localOnly === undefined ? true : policy.localOnly;
  if (typeof localOnly !== 'boolean') fail('invalid_policy', 'policy.localOnly must be a boolean');
  const list = policy.allowedDestinations === undefined ? [] : policy.allowedDestinations;
  if (!Array.isArray(list)) fail('invalid_policy', 'policy.allowedDestinations must be an array');
  const allowedDestinations = [];
  const seen = new Set();
  for (const entry of list) {
    if (!isPlainObject(entry)) fail('invalid_policy', 'each allowed destination must be an object');
    for (const key of Object.keys(entry)) {
      if (!POLICY_DESTINATION_KEYS.has(key)) fail('invalid_policy', `unknown allowed destination field "${key}"`);
    }
    if (entry.locality !== undefined && entry.locality !== 'remote') {
      fail('invalid_policy', 'allowed destination entries are remote destinations');
    }
    const destination = normalizeDestination({
      ...(entry.id === undefined ? {} : { id: entry.id }),
      locality: 'remote',
      providerId: entry.providerId,
      region: entry.region,
    });
    if (seen.has(destination.id)) fail('invalid_policy', `duplicate allowed destination id "${destination.id}"`);
    seen.add(destination.id);
    const maxClassification = entry.maxClassification === undefined
      ? 'public'
      : normalizeClassification(entry.maxClassification);
    if (maxClassification === 'unknown') {
      fail('invalid_policy', 'allowlist maxClassification must be a concrete classification');
    }
    const channels = entry.channels === undefined
      ? [...EGRESS_OUTBOUND_CHANNELS]
      : normalizeChannels(entry.channels, 'allowed destination channels');
    allowedDestinations.push(deepFreeze({
      id: destination.id,
      providerId: destination.providerId,
      region: destination.region,
      maxClassification,
      channels,
    }));
  }
  return deepFreeze({ schema: EGRESS_POLICY_SCHEMA, localOnly, allowedDestinations });
}

/* ------------------------------------------------------------------ */
/* Operation analysis (effective classification + exact digest)       */
/* ------------------------------------------------------------------ */

const OPERATION_BUCKETS = Object.freeze([
  ['promptRevision', 'prompt_revision'],
  ['retrievedMemory', 'retrieved_memory'],
  ['contextEntries', 'context_entry'],
  ['attachments', 'attachment'],
  ['derivedSummaries', 'derived_summary'],
  ['reviewerHandoffs', 'reviewer_handoff'],
  ['cachedOutputs', 'cached_output'],
  ['toolOutputs', 'tool_output'],
  ['telemetry', 'telemetry'],
  ['filePreviews', 'file_preview'],
  ['logs', 'log'],
  ['sources', null],
]);

const OPERATION_KEYS = new Set([
  'id', 'digest', 'classification', 'dataClass', 'content',
  ...OPERATION_BUCKETS.map(([key]) => key),
]);

/**
 * Analyse an operation descriptor and compute its effective classification.
 * The descriptor carries only metadata: a digest, optional raw `content`
 * (hashed for verification, never retained), optional declared classification
 * and any number of tagged sources grouped by origin bucket.
 */
export function analyzeOperation(operation) {
  if (!isPlainObject(operation)) fail('invalid_operation', 'operation must be an object');
  for (const key of Object.keys(operation)) {
    if (!OPERATION_KEYS.has(key)) fail('invalid_operation', `unknown operation field "${key}"`);
  }
  const id = safeId(operation.id, 'operation.id');
  const digest = normalizeOperationDigest(operation.digest);

  const collected = [];
  const seen = new Map();
  for (const [key, bucketKind] of OPERATION_BUCKETS) {
    if (operation[key] === undefined) continue;
    const rawValue = operation[key];
    const list = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const raw of list) {
      if (!isPlainObject(raw)) fail('invalid_source', `${key} entries must be source descriptors`);
      const source = normalizeSource(bucketKind !== null && raw.kind === undefined
        ? { ...raw, kind: bucketKind }
        : raw);
      if (seen.has(source.id)) {
        fail('duplicate_source', `source id "${source.id}" appears more than once (fields: ${seen.get(source.id)}, ${key})`);
      }
      seen.set(source.id, key);
      collected.push(source);
    }
  }

  let explicit = null;
  if (operation.classification !== undefined) {
    explicit = normalizeClassification(operation.classification);
  }
  if (operation.dataClass !== undefined) {
    const dataClass = normalizeClassification(operation.dataClass);
    if (explicit === null || EGRESS_CLASSIFICATION_RANK[dataClass] > EGRESS_CLASSIFICATION_RANK[explicit]) {
      explicit = dataClass;
    }
  }

  const aggregate = collected.length > 0 ? effectiveClassification(collected) : null;
  let level;
  if (aggregate === null) level = explicit === null ? 'unknown' : explicit;
  else if (explicit !== null && EGRESS_CLASSIFICATION_RANK[explicit] > EGRESS_CLASSIFICATION_RANK[aggregate.level]) level = explicit;
  else level = aggregate.level;

  let contributors = aggregate ? aggregate.contributors : [];
  if (explicit !== null && EGRESS_CLASSIFICATION_RANK[explicit] === EGRESS_CLASSIFICATION_RANK[level]
    && (aggregate === null || EGRESS_CLASSIFICATION_RANK[explicit] > EGRESS_CLASSIFICATION_RANK[aggregate.level])) {
    contributors = [
      ...contributors,
      { id: 'operation-classification', kind: 'operation', tag: 'operation:declared_classification', classification: explicit },
    ];
  }

  const counts = aggregate
    ? { ...aggregate.counts }
    : { public: 0, internal: 0, confidential: 0, highly_confidential: 0, unknown: 0 };

  const classification = deepFreeze({
    level,
    rank: EGRESS_CLASSIFICATION_RANK[level],
    sourceCount: collected.length,
    counts,
    contributors,
    tags: collected.map((source) => source.tag),
    quarantined: level === 'unknown',
    localOnly: EGRESS_LOCAL_ONLY_CLASSIFICATIONS.includes(level),
    declared: explicit,
  });

  return deepFreeze({ id, digest, sources: collected, classification });
}

/* ------------------------------------------------------------------ */
/* Exact operation digest + redaction helpers                          */
/* ------------------------------------------------------------------ */

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Deterministic JSON with recursively sorted object keys. */
export function egressStableStringify(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('invalid_digest_input', 'digest input must not contain non-finite numbers');
    return JSON.stringify(value);
  }
  if (type === 'undefined') fail('invalid_digest_input', 'digest input must not contain undefined');
  if (type === 'bigint' || type === 'function' || type === 'symbol') {
    fail('invalid_digest_input', 'digest input must be JSON data');
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? 'null' : egressStableStringify(entry))).join(',')}]`;
  }
  if (!isPlainObject(value)) fail('invalid_digest_input', 'digest input must be JSON data');
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${egressStableStringify(value[key])}`).join(',')}}`;
}

/**
 * Exact deterministic operation digest: binds operation id, effective
 * classification and a SHA-256 of the canonical content. The exact destination
 * and channel set are bound separately by the approval record (and every
 * decision/ledger entry carries the exact destination too), so the same digest
 * can be evaluated for a different destination/fallback only against that
 * destination's own policy and approval.
 */
export function computeOperationDigest({ operationId, classification, content } = {}) {
  const id = safeId(operationId, 'operationId');
  const level = classification === undefined ? 'unknown' : normalizeClassification(classification);
  if (content === undefined) fail('invalid_argument', 'content is required to compute an operation digest');
  const contentDigest = `sha256:${sha256Hex(egressStableStringify(content))}`;
  const payload = {
    schema: EGRESS_OPERATION_DIGEST_SCHEMA,
    operationId: id,
    classification: level,
    contentDigest,
  };
  return `sha256:${sha256Hex(egressStableStringify(payload))}`;
}

const SECRET_REDACTION_PATTERNS = Object.freeze([
  {
    kind: 'private_key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { kind: 'aws_access_key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'github_token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { kind: 'api_key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { kind: 'bearer_token', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi },
  {
    kind: 'assigned_secret',
    pattern: /\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s,;]{4,})/gi,
  },
]);

const MARKER_PLACEHOLDER = '[REDACTED:explicit_marker]';

/**
 * Deterministic redaction for outbound-adjacent text (telemetry, logs, file
 * previews, diagnostics). Replaces every explicit marker (literal, longest
 * first) and common secret shapes with `[REDACTED:<kind>]`.
 *
 * Returns `{ text, count, kinds, counts }`; the caller uses `.text`.
 */
export function redactEgressText(text, options = {}) {
  if (typeof text !== 'string') fail('invalid_argument', 'text must be a string');
  if (!isPlainObject(options)) fail('invalid_argument', 'redaction options must be an object');
  const allowed = new Set(['markers']);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('invalid_argument', `unknown redaction option "${key}"`);
  }
  const markersInput = options.markers === undefined ? [] : options.markers;
  if (!Array.isArray(markersInput)) fail('invalid_argument', 'markers must be an array of strings');
  const markers = new Set();
  for (const marker of markersInput) {
    if (typeof marker !== 'string' || marker.length === 0) {
      fail('invalid_argument', 'every marker must be a non-empty string');
    }
    if (marker.length > 512) fail('invalid_argument', 'a marker must be at most 512 characters');
    markers.add(marker);
  }
  const orderedMarkers = [...markers].sort((a, b) => (b.length - a.length) || (a < b ? -1 : a > b ? 1 : 0));

  const counts = {};
  let total = 0;
  let out = text;
  for (const marker of orderedMarkers) {
    const pieces = out.split(marker);
    if (pieces.length > 1) {
      const occurrences = pieces.length - 1;
      total += occurrences;
      counts.explicit_marker = (counts.explicit_marker ?? 0) + occurrences;
      out = pieces.join(MARKER_PLACEHOLDER);
    }
  }
  for (const { kind, pattern } of SECRET_REDACTION_PATTERNS) {
    out = out.replace(pattern, () => {
      total += 1;
      counts[kind] = (counts[kind] ?? 0) + 1;
      return `[REDACTED:${kind}]`;
    });
  }
  const kinds = Object.keys(counts).sort();
  const sortedCounts = {};
  for (const kind of kinds) sortedCounts[kind] = counts[kind];
  return deepFreeze({ text: out, count: total, kinds, counts: sortedCounts });
}

/** Convenience string-only variant of redactEgressText. */
export function redactEgressString(text, options = {}) {
  return redactEgressText(text, options).text;
}

/* ------------------------------------------------------------------ */
/* State: approvals and the redacted outbound ledger                   */
/* ------------------------------------------------------------------ */

/** Fresh empty deterministic state (approvals + outbound ledger). */
export function createEgressState() {
  return deepFreeze({
    schema: EGRESS_STATE_SCHEMA,
    approvalSeq: 0,
    ledgerSeq: 0,
    approvals: [],
    ledger: [],
  });
}

function requireState(state) {
  if (!isPlainObject(state) || state.schema !== EGRESS_STATE_SCHEMA
    || !Array.isArray(state.approvals) || !Array.isArray(state.ledger)
    || typeof state.approvalSeq !== 'number' || typeof state.ledgerSeq !== 'number') {
    fail('invalid_state', 'state must be created by createEgressState()');
  }
  return state;
}

/**
 * Grant an explicit authorization approval bound to the exact operation
 * digest, classification, destination, channel set and expiry.
 */
export function grantApproval(state, input) {
  const st = requireState(state);
  if (!isPlainObject(input)) fail('invalid_approval', 'approval input must be an object');
  const allowed = new Set([
    'now', 'approvalId', 'basis', 'approvedBy', 'operationDigest',
    'classification', 'destination', 'channels', 'expiresAt',
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('invalid_approval', `unknown approval field "${key}"`);
  }
  const now = parseTime(input.now, 'now');
  if (!EGRESS_APPROVAL_BASES.includes(input.basis)) {
    fail('invalid_approval', `basis must be one of ${EGRESS_APPROVAL_BASES.join(', ')}`);
  }
  const approvedBy = safeId(input.approvedBy, 'approvedBy');
  const operationDigest = normalizeOperationDigest(input.operationDigest);
  const classification = normalizeClassification(input.classification);
  if (classification === 'unknown') {
    fail('invalid_approval', 'cannot approve an unknown classification; resolve it first');
  }
  const destination = normalizeDestination(input.destination);
  if (destination.locality !== 'remote') {
    fail('invalid_approval', 'approval records apply only to remote destinations');
  }
  const channels = input.channels === undefined ? ['dispatch'] : normalizeChannels(input.channels, 'channels');
  const expires = parseTime(input.expiresAt, 'expiresAt');
  if (expires.ms <= now.ms) fail('invalid_approval', 'expiresAt must be in the future of now');
  const approvalId = input.approvalId === undefined
    ? `apr-${String(st.approvalSeq + 1).padStart(6, '0')}`
    : safeId(input.approvalId, 'approvalId');
  if (st.approvals.some((approval) => approval.id === approvalId)) {
    fail('approval_exists', `an approval with id "${approvalId}" already exists`);
  }
  const approval = deepFreeze({
    schema: EGRESS_APPROVAL_SCHEMA,
    id: approvalId,
    approvalSeq: st.approvalSeq + 1,
    basis: input.basis,
    approvedBy,
    operationDigest,
    classification,
    destination: destinationBinding(destination),
    channels,
    grantedAt: now.iso,
    expiresAt: expires.iso,
    revokedAt: null,
    revokedBy: null,
    revocationReason: null,
    consumedAt: null,
    consumedOperationId: null,
    consumedOperationDigest: null,
    consumedChannel: null,
  });
  const next = deepFreeze({
    ...st,
    approvalSeq: st.approvalSeq + 1,
    approvals: [...st.approvals, approval],
  });
  return { state: next, approval };
}

/**
 * Revoke an approval. Idempotent: revoking an already-revoked approval returns
 * the same state and record. Prior ledger entries are never rewritten.
 */
export function revokeApproval(state, input) {
  const st = requireState(state);
  if (!isPlainObject(input)) fail('invalid_approval', 'revocation input must be an object');
  const allowed = new Set(['now', 'approvalId', 'revokedBy', 'reason']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('invalid_approval', `unknown revocation field "${key}"`);
  }
  const now = parseTime(input.now, 'now');
  const approvalId = safeId(input.approvalId, 'approvalId');
  const index = st.approvals.findIndex((approval) => approval.id === approvalId);
  if (index === -1) fail('approval_not_found', `approval "${approvalId}" does not exist`);
  const current = st.approvals[index];
  if (current.revokedAt !== null) return { state: st, approval: current, changed: false };
  const revokedBy = input.revokedBy === undefined ? 'owner' : safeId(input.revokedBy, 'revokedBy');
  let revocationReason = null;
  if (input.reason !== undefined && input.reason !== null) {
    if (typeof input.reason !== 'string' || !SOURCE_TAG_RE.test(input.reason)) {
      fail('invalid_approval', 'reason must be a safe token (letters, digits, . _ : -; max 40 chars)');
    }
    revocationReason = input.reason;
  }
  const approval = deepFreeze({
    ...current,
    revokedAt: now.iso,
    revokedBy,
    revocationReason,
  });
  const approvals = st.approvals.slice();
  approvals[index] = approval;
  const next = deepFreeze({ ...st, approvals });
  return { state: next, approval, changed: true };
}

/**
 * Consume an approval once, bound to the exact operation that was allowed.
 * The caller records the allowed outbound ledger entry in the same state
 * transition (recordOutbound's explicit `consumeApproval: true` opt-in). A
 * second consume is an idempotent no-op with changed:false; a mismatch of
 * the bound digest/channel, an expired or a revoked approval fails closed.
 */
export function consumeApproval(state, input) {
  const st = requireState(state);
  if (!isPlainObject(input)) fail('invalid_approval', 'consumption input must be an object');
  const allowed = new Set(['now', 'approvalId', 'operationDigest', 'operationId', 'channel']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail('invalid_approval', `unknown consumption field "${key}"`);
  }
  const now = parseTime(input.now, 'now');
  const approvalId = safeId(input.approvalId, 'approvalId');
  const index = st.approvals.findIndex((approval) => approval.id === approvalId);
  if (index === -1) fail('approval_not_found', `approval "${approvalId}" does not exist`);
  const current = st.approvals[index];
  if (current.consumedAt !== null && current.consumedAt !== undefined) {
    return { state: st, approval: current, changed: false };
  }
  if (input.operationDigest !== undefined
    && normalizeOperationDigest(input.operationDigest) !== current.operationDigest) {
    fail('approval_binding_mismatch', 'the approval is bound to a different operation digest');
  }
  if (input.channel !== undefined && !current.channels.includes(input.channel)) {
    fail('approval_binding_mismatch', 'the approval does not cover this outbound channel');
  }
  if (current.revokedAt !== null) fail('approval_revoked', 'a revoked approval cannot be consumed');
  if (now.ms < Date.parse(current.grantedAt)) fail('approval_not_yet_valid', 'the approval is not valid yet');
  if (now.ms >= Date.parse(current.expiresAt)) fail('approval_expired', 'an expired approval cannot be consumed');
  const approval = deepFreeze({
    ...current,
    consumedAt: now.iso,
    consumedOperationId: typeof input.operationId === 'string' && input.operationId ? input.operationId.slice(0, 200) : null,
    consumedOperationDigest: current.operationDigest,
    consumedChannel: typeof input.channel === 'string' && input.channel ? input.channel : null,
  });
  const approvals = st.approvals.slice();
  approvals[index] = approval;
  const next = deepFreeze({ ...st, approvals });
  return { state: next, approval, changed: true };
}

function evaluateApprovals(approvals, ctx) {
  if (approvals.length === 0) return { code: CODES.DENY_APPROVAL_REQUIRED };
  const sameDigest = approvals.filter((approval) => approval.operationDigest === ctx.operationDigest);
  if (sameDigest.length === 0) return { code: CODES.DENY_APPROVAL_DIGEST_MISMATCH };
  const matchingDestination = sameDigest.filter((approval) => sameDestination(approval.destination, ctx.destination));
  if (matchingDestination.length === 0) return { code: CODES.DENY_APPROVAL_DESTINATION_MISMATCH };
  const matchingClassification = matchingDestination.filter((approval) => approval.classification === ctx.classification);
  if (matchingClassification.length === 0) return { code: CODES.DENY_APPROVAL_CLASSIFICATION_MISMATCH };
  const matchingChannel = matchingClassification.filter((approval) => approval.channels.includes(ctx.channel));
  if (matchingChannel.length === 0) return { code: CODES.DENY_APPROVAL_CHANNEL_MISMATCH };
  const notRevoked = matchingChannel.filter((approval) => approval.revokedAt === null);
  if (notRevoked.length === 0) return { code: CODES.DENY_APPROVAL_REVOKED };
  const started = notRevoked.filter((approval) => Date.parse(approval.grantedAt) <= ctx.nowMs);
  if (started.length === 0) return { code: CODES.DENY_APPROVAL_NOT_YET_VALID };
  const unexpired = started.filter((approval) => ctx.nowMs < Date.parse(approval.expiresAt));
  if (unexpired.length === 0) return { code: CODES.DENY_APPROVAL_EXPIRED };
  const unconsumed = unexpired.filter((approval) => approval.consumedAt === null || approval.consumedAt === undefined);
  if (unconsumed.length === 0) return { code: CODES.DENY_APPROVAL_CONSUMED };
  return { approval: unconsumed[0] };
}

function freezeDecision(base, decision, code, extra = {}) {
  return deepFreeze({
    schema: EGRESS_DECISION_SCHEMA,
    ...base,
    decision,
    allowed: decision === 'allow',
    code,
    reason: REASONS[code],
    ownerAction: OWNER_ACTIONS[code] ?? null,
    basis: extra.basis ?? null,
    approvedBy: extra.approvedBy ?? null,
    approvalId: extra.approvalId ?? null,
    approvalExpiresAt: extra.approvalExpiresAt ?? null,
  });
}

/**
 * Final outbound decision at dispatch. Pure: reads approvals from state and
 * returns a frozen decision; state is not modified (use recordOutbound to
 * append the redacted ledger entry).
 *
 * request = { now, operation, destination, channel?, policy? }
 *   - operation: descriptor accepted by analyzeOperation (id, digest, sources…)
 *   - channel: one of EGRESS_OUTBOUND_CHANNELS (default 'dispatch')
 *   - policy: destination policy (missing → local-only)
 */
export function decideOutbound(state, request) {
  const st = requireState(state);
  if (!isPlainObject(request)) fail('invalid_request', 'outbound request must be an object');
  const now = parseTime(request.now, 'now');
  const channel = request.channel === undefined ? 'dispatch' : request.channel;
  if (!EGRESS_OUTBOUND_CHANNELS.includes(channel)) {
    fail('invalid_channel', `channel must be one of ${EGRESS_OUTBOUND_CHANNELS.join(', ')}`);
  }
  const destination = normalizeDestination(request.destination);
  const policy = normalizePolicy(request.policy);
  const operation = analyzeOperation(request.operation);

  const base = {
    evaluatedAt: now.iso,
    operationId: operation.id,
    operationDigest: operation.digest,
    channel,
    destination: destinationBinding(destination),
    classification: operation.classification.level,
    classificationRank: operation.classification.rank,
    sourceTags: operation.classification.tags,
    sourceCount: operation.classification.sourceCount,
    contributors: operation.classification.contributors,
    quarantined: operation.classification.level === 'unknown',
  };

  const rawOperation = request.operation;
  const hasContent = Object.prototype.hasOwnProperty.call(rawOperation, 'content')
    && rawOperation.content !== undefined;
  if (hasContent) {
    const expected = computeOperationDigest({
      operationId: operation.id,
      destination,
      classification: operation.classification.level,
      content: rawOperation.content,
    });
    if (expected !== operation.digest) {
      return freezeDecision(base, 'deny', CODES.DENY_OPERATION_DIGEST_MISMATCH);
    }
  }

  const level = operation.classification.level;
  if (destination.locality === 'local') {
    return freezeDecision(
      base,
      'allow',
      level === 'unknown' ? CODES.ALLOW_LOCAL_QUARANTINED : CODES.ALLOW_LOCAL,
    );
  }

  if (level === 'unknown') return freezeDecision(base, 'quarantine', CODES.QUARANTINE_UNKNOWN);
  if (EGRESS_LOCAL_ONLY_CLASSIFICATIONS.includes(level)) {
    return freezeDecision(base, 'deny', CODES.DENY_CLASSIFICATION_REMOTE_PROHIBITED);
  }
  if (policy.localOnly) return freezeDecision(base, 'deny', CODES.DENY_LOCAL_ONLY_POLICY);

  const entry = policy.allowedDestinations.find((candidate) => candidate.id === destination.id
    && candidate.providerId === destination.providerId
    && candidate.region === destination.region);
  if (!entry) return freezeDecision(base, 'deny', CODES.DENY_DESTINATION_NOT_ALLOWED);
  if (EGRESS_CLASSIFICATION_RANK[level] > EGRESS_CLASSIFICATION_RANK[entry.maxClassification]) {
    return freezeDecision(base, 'deny', CODES.DENY_CLASSIFICATION_EXCEEDS_DESTINATION);
  }
  if (!entry.channels.includes(channel)) {
    return freezeDecision(base, 'deny', CODES.DENY_CHANNEL_NOT_ALLOWED);
  }

  const approvalResult = evaluateApprovals(st.approvals, {
    operationDigest: operation.digest,
    destination: destinationBinding(destination),
    classification: level,
    channel,
    nowMs: now.ms,
  });
  if (!approvalResult.approval) {
    return freezeDecision(base, 'deny', approvalResult.code);
  }
  const approval = approvalResult.approval;
  return freezeDecision(base, 'allow', CODES.ALLOW_REMOTE_WITH_BASIS, {
    basis: approval.basis,
    approvedBy: approval.approvedBy,
    approvalId: approval.id,
    approvalExpiresAt: approval.expiresAt,
  });
}

/**
 * Evaluate every candidate destination in order (an explicit fallback chain).
 * Each candidate is decided independently by decideOutbound with the same
 * channel; the first allowed candidate is selected. A fallback is never
 * selected unless its own destination, classification, channel policy and
 * approval all pass.
 */
export function decideDestinationChain(state, request) {
  const st = requireState(state);
  if (!isPlainObject(request)) fail('invalid_request', 'chain request must be an object');
  if (!Array.isArray(request.destinations) || request.destinations.length === 0) {
    fail('invalid_request', 'destinations must be a non-empty array');
  }
  const channel = request.channel === undefined ? 'fallback' : request.channel;
  const attempts = request.destinations.map((destination) => decideOutbound(st, {
    now: request.now,
    operation: request.operation,
    policy: request.policy,
    channel,
    destination,
  }));
  const selectedIndex = attempts.findIndex((attempt) => attempt.decision === 'allow');
  const decision = selectedIndex >= 0
    ? 'allow'
    : (attempts.some((attempt) => attempt.decision === 'quarantine') ? 'quarantine' : 'deny');
  return deepFreeze({
    decision,
    allowed: decision === 'allow',
    selectedIndex: selectedIndex >= 0 ? selectedIndex : null,
    selectedDestinationId: selectedIndex >= 0 ? attempts[selectedIndex].destination.id : null,
    attempts,
  });
}

/**
 * Decide AND append the redacted outbound ledger entry. The ledger entry is
 * built from an explicit whitelist (destination binding, classification,
 * decision, reason code/reason, approvedBy, exact operation digest and time) and
 * never includes the operation's raw content, prompt text or secret markers.
 */
export function recordOutbound(state, request) {
  const st = requireState(state);
  const decision = decideOutbound(st, request);
  const seq = st.ledgerSeq + 1;
  const entry = deepFreeze({
    schema: EGRESS_LEDGER_ENTRY_SCHEMA,
    seq,
    at: decision.evaluatedAt,
    decision: decision.decision,
    code: decision.code,
    reason: decision.reason,
    operationId: decision.operationId,
    operationDigest: decision.operationDigest,
    channel: decision.channel,
    classification: decision.classification,
    destination: decision.destination,
    approvedBy: decision.approvedBy,
    approvalId: decision.approvalId,
    basis: decision.basis,
    quarantined: decision.quarantined,
  });
  let next = deepFreeze({
    ...st,
    ledgerSeq: seq,
    ledger: [...st.ledger, entry],
  });
  // Runtime consume-once (W374-O1): the explicit opt-in consumes the exact
  // approval that authorized this allowed entry, in the SAME state transition
  // that appends the ledger entry. Callers that do not opt in retain the pure
  // reusable decision semantics used by the egress policy unit tests.
  if (request.consumeApproval === true && decision.allowed === true && decision.approvalId) {
    const consumed = consumeApproval(next, {
      now: request.now,
      approvalId: decision.approvalId,
      operationDigest: decision.operationDigest,
      operationId: decision.operationId,
      channel: decision.channel,
    });
    next = consumed.state;
  }
  return { state: next, decision, entry };
}

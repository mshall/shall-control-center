/**
 * V7.1 P1-08 — pure deterministic Context Quality Monitor.
 *
 * Reads approved, scoped memory/knowledge metadata (never body content),
 * current authorised requirements, review scheduling metadata and caller-
 * supplied retrieval metadata. Produces a content-free quality report:
 * outdated, expired, missing-evidence, contradictory, duplicated/near-
 * duplicate, stale/low-trust, token-impact, retrieved-scope and coverage-gap
 * findings, plus recommended owner correction descriptors.
 *
 * The monitor is read-only: it never mutates its inputs, never deletes,
 * approves, revokes, edits, pins or rebuilds anything. Every recommendation
 * is a pure descriptor with `requiresOwnerAction: true`, `autoApply: false`
 * and `applied: false`.
 *
 * Purity: the clock is injected (`clock` function or `now` value); there is
 * no filesystem, network, timer, process access or randomness. The only
 * dependency is deterministic SHA-256 hashing of the canonical report.
 *
 * Contradiction detection is deterministic (normalised topic + contentHash /
 * explicit ids); there is no semantic inference. Deleted and revoked entries
 * are represented only as `{ id, reason }` and never contribute scope,
 * topic, source, hash, token counts or content anywhere in the report.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-08
 *   docs/implementation/V7_REQUIREMENTS_REGISTER.md V7-C3-01..04
 *   docs/implementation/workstreams/v7-context-manager.md
 *   docs/implementation/workstreams/v7-context-prompt.md
 *   docs/implementation/workstreams/v7-context-backup-wiring.md
 */

import { createHash } from 'node:crypto';

export const CONTEXT_QUALITY_SCHEMA = 'shall.contextQuality.report.v1';
export const CONTEXT_QUALITY_VERSION = 1;
export const CONTEXT_QUALITY_MONITOR_SCHEMA = 'shall.contextQuality.monitor.v1';
export const CONTEXT_QUALITY_CORRECTION_SCHEMA = 'shall.contextQuality.ownerAction.v1';

export const CONTEXT_QUALITY_STATUSES = Object.freeze([
  'approved',
  'proposed',
  'excluded',
  'expired',
  'revoked',
  'deleted',
]);

export const CONTEXT_QUALITY_TRUST_LEVELS = Object.freeze(['untrusted', 'low', 'reviewed', 'trusted']);
export const CONTEXT_QUALITY_TRUST_RANK = Object.freeze({ untrusted: 0, low: 1, reviewed: 2, trusted: 3 });

/** Actions a pure owner-correction descriptor can express. No approve action exists. */
export const CONTEXT_QUALITY_ACTIONS = Object.freeze([
  'edit',
  'review',
  'set_trust',
  'pin',
  'unpin',
  'revoke',
  'expire',
  'delete',
  'rebuild_index',
]);

/** Metadata fields an `edit` descriptor may patch. Body content is never part of this monitor. */
export const CONTEXT_QUALITY_EDITABLE_FIELDS = Object.freeze([
  'topic',
  'source',
  'reviewIntervalDays',
  'reviewedAt',
  'reviewAt',
  'expiresAt',
  'contentHash',
]);

export const DEFAULT_CONTEXT_QUALITY_POLICY = Object.freeze({
  reviewIntervalDays: 90,
  staleAfterDays: 90,
  lowTrustLevels: Object.freeze(['untrusted', 'low']),
});

/** Canonical issue keys used by token-impact counters (entries may match more than one). */
export const CONTEXT_QUALITY_ISSUE_KEYS = Object.freeze([
  'expired',
  'superseded',
  'outdated',
  'stale',
  'low_trust',
  'missing_evidence',
  'contradictory',
  'duplicate',
  'near_duplicate',
  'unknown_dates',
  'missing_topic',
]);

export class ContextQualityError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'ContextQualityError';
    this.code = code;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_REVIEW_DAYS = 1;
const MAX_REVIEW_DAYS = 3650;
const EXCLUDED_REASON = Object.freeze({
  deleted: 'deleted',
  revoked: 'revoked',
  proposed: 'proposed',
  excluded: 'excluded',
});
const MISSING_EVIDENCE_REASON = Object.freeze({
  missing: 'missing_source',
  deleted: 'source_deleted',
  revoked: 'source_revoked',
  unavailable: 'source_unavailable',
});
const RETRIEVAL_IGNORED_REASON = Object.freeze({
  deleted: 'deleted',
  revoked: 'revoked',
  proposed: 'proposed',
  excluded: 'excluded',
});
const REQUESTED_CHECKS = Object.freeze(['entries', 'requirements', 'currentRequirements', 'retrievals', 'retrievalMetadata', 'coverage']);

function fail(code, message) {
  throw new ContextQualityError(code, message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortStrings(values) {
  return [...values].sort(compareStrings);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function daysBetween(fromMs, toMs) {
  return round2((toMs - fromMs) / DAY_MS);
}

function isoOrNull(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

function isoFromDateTime(value) {
  if (value === undefined || value === null || value === '') return { ms: null, invalid: false };
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  else ms = NaN;
  if (!Number.isFinite(ms)) return { ms: null, invalid: true };
  return { ms, invalid: false };
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',')}]`;
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(compareStrings);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function deepCloneJson(value, label) {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) fail('contextQuality/invalid-correction', `${label} must be JSON-serialisable`);
    return JSON.parse(text);
  } catch {
    return fail('contextQuality/invalid-correction', `${label} must be JSON-serialisable`);
  }
}

function requireNonEmptyString(value, code, label) {
  if (typeof value !== 'string' || value.trim() === '') fail(code, `${label} must be a non-empty string`);
  return value.trim();
}

function optionalStringOrNull(value, code, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(code, `${label} must be a string or null`);
  return value.trim() === '' ? null : value.trim();
}

function normalizeIdList(value, code, label) {
  if (value === undefined || value === null) return [];
  let list;
  if (typeof value === 'string') list = [value];
  else if (Array.isArray(value)) list = value;
  else return fail(code, `${label} must be a string or string array`);
  const ids = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || item.trim() === '') fail(code, `${label} must contain non-empty string ids`);
    const id = item.trim();
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return sortStrings(ids);
}

function canonicalScopeValue(value, depth) {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('contextQuality/invalid-scope', 'scope numbers must be finite');
    return value;
  }
  if (depth > 20) fail('contextQuality/invalid-scope', 'scope nesting is too deep');
  if (Array.isArray(value)) return value.map((item) => canonicalScopeValue(item, depth + 1));
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort(compareStrings)) out[key] = canonicalScopeValue(value[key], depth + 1);
    return out;
  }
  return fail('contextQuality/invalid-scope', 'scope must contain only JSON primitives, arrays and objects');
}

function normalizeScope(value, label = 'scope') {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) fail('contextQuality/invalid-scope', `${label} must not be empty`);
    return text;
  }
  if (!isPlainObject(value)) fail('contextQuality/invalid-scope', `${label} must be a non-empty string or object`);
  const keys = Object.keys(value);
  if (keys.length === 0) fail('contextQuality/invalid-scope', `${label} must not be an empty object`);
  const out = {};
  for (const key of keys.sort(compareStrings)) out[key] = canonicalScopeValue(value[key], 1);
  return out;
}

function scopeKeyOf(normalizedScope) {
  return typeof normalizedScope === 'string'
    ? `s:${normalizedScope}`
    : `o:${stableStringify(normalizedScope)}`;
}

/** Deterministic, collision-free scope key for grouping (exported for callers). */
export function contextQualityScopeKey(scope) {
  return scopeKeyOf(normalizeScope(scope));
}

function normalizeSource(raw, code, label) {
  if (raw === undefined || raw === null || raw === '') return { source: null, state: 'missing' };
  if (typeof raw === 'string') {
    const ref = raw.trim();
    if (!ref) return { source: null, state: 'missing' };
    return { source: { type: null, ref, status: 'available' }, state: 'available' };
  }
  if (!isPlainObject(raw)) fail(code, `${label} must be a string, object or null`);
  const type = typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : null;
  const ref = typeof raw.ref === 'string' && raw.ref.trim() ? raw.ref.trim() : null;
  if (!type && !ref) return { source: null, state: 'missing' };
  let state = 'available';
  if (raw.deleted === true) state = 'deleted';
  else if (raw.revoked === true) state = 'revoked';
  else if (raw.exists === false) state = 'missing';
  else if (typeof raw.status === 'string') {
    const status = raw.status.trim().toLowerCase();
    if (status === 'deleted' || status === 'removed') state = 'deleted';
    else if (status === 'revoked') state = 'revoked';
    else if (status === 'missing' || status === 'absent') state = 'missing';
    else if (status === 'active' || status === 'available' || status === 'ok' || status === 'present' || status === 'verified') state = 'available';
    else state = 'unavailable';
  }
  return { source: { type, ref, status: state }, state };
}

function normalizeTrust(raw, code, label) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || !CONTEXT_QUALITY_TRUST_LEVELS.includes(raw)) {
    fail(code, `${label} must be one of ${CONTEXT_QUALITY_TRUST_LEVELS.join(', ')}`);
  }
  return raw;
}

function normalizeAuthority(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') return raw.trim() === '' ? null : raw.trim();
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return null;
}

function normalizeTokenEstimate(raw, code, label) {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    fail(code, `${label} must be a non-negative integer`);
  }
  return raw;
}

function normalizeReviewInterval(raw, fallback, code, label) {
  if (raw === undefined || raw === null) return fallback;
  if (!Number.isInteger(raw) || raw < MIN_REVIEW_DAYS || raw > MAX_REVIEW_DAYS) {
    fail(code, `${label} must be an integer between ${MIN_REVIEW_DAYS} and ${MAX_REVIEW_DAYS}`);
  }
  return raw;
}

function normalizeTopic(raw, code, label) {
  if (raw === undefined || raw === null) return { topic: null, topicKey: null };
  if (typeof raw !== 'string') fail(code, `${label} must be a string or null`);
  const topic = raw.trim();
  if (!topic) return { topic: null, topicKey: null };
  return { topic, topicKey: topic.toLowerCase().replace(/\s+/g, ' ') };
}

function normalizeContentHash(raw, code, label) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') fail(code, `${label} must be a string or null`);
  return raw.trim() === '' ? null : raw.trim();
}

function emptyIssueCounters() {
  const counters = {};
  for (const key of CONTEXT_QUALITY_ISSUE_KEYS) counters[key] = 0;
  return counters;
}

function addIssueCounter(counters, key, amount = 1) {
  counters[key] = (counters[key] ?? 0) + amount;
}

function addDateIssue(dateIssues, entity, id, fields, reason) {
  const key = `${entity}:${id}`;
  let record = dateIssues.get(key);
  if (!record) {
    record = { entity, id, fields: new Set(), reasons: new Set() };
    dateIssues.set(key, record);
  }
  for (const field of fields) record.fields.add(field);
  record.reasons.add(reason);
}

function parseEntries(rawEntries, nowMs, policy, dateIssues) {
  if (!Array.isArray(rawEntries)) fail('contextQuality/invalid-input', 'entries must be an array');
  const seenIds = new Set();
  const excluded = [];
  const excludedReasonById = new Map();
  const entries = [];

  rawEntries.forEach((raw, index) => {
    if (!isPlainObject(raw)) fail('contextQuality/invalid-entry', `entry at index ${index} must be an object`);
    const id = requireNonEmptyString(raw.id, 'contextQuality/invalid-entry', `entry at index ${index} id`);
    if (seenIds.has(id)) fail('contextQuality/duplicate-entry-id', `duplicate entry id: ${id}`);
    seenIds.add(id);

    const status = raw.status === undefined || raw.status === null ? 'approved' : raw.status;
    if (typeof status !== 'string' || !CONTEXT_QUALITY_STATUSES.includes(status)) {
      fail('contextQuality/invalid-entry', `entry ${id} has an unsupported status`);
    }
    if (hasOwn(EXCLUDED_REASON, status)) {
      const reason = EXCLUDED_REASON[status];
      excluded.push({ id, reason });
      excludedReasonById.set(id, reason);
      return;
    }

    const code = 'contextQuality/invalid-entry';
    const scope = normalizeScope(raw.scope, `entry ${id} scope`);
    const scopeKey = scopeKeyOf(scope);
    const { topic, topicKey } = normalizeTopic(raw.topic, code, `entry ${id} topic`);
    const trustRaw = raw.trust !== undefined ? raw.trust : raw.trustLevel;
    const trust = normalizeTrust(trustRaw, code, `entry ${id} trust`);
    const { source, state: sourceState } = normalizeSource(raw.source, code, `entry ${id} source`);
    const pinned = raw.pinned === undefined ? false : raw.pinned;
    if (typeof pinned !== 'boolean') fail(code, `entry ${id} pinned must be a boolean`);
    const authorityRaw = raw.authority !== undefined ? raw.authority : raw.instructionalAuthority;
    const authority = normalizeAuthority(authorityRaw);
    const tokenEstimate = normalizeTokenEstimate(raw.tokenEstimate, code, `entry ${id} tokenEstimate`);
    const reviewIntervalDays = normalizeReviewInterval(raw.reviewIntervalDays, policy.reviewIntervalDays, code, `entry ${id} reviewIntervalDays`);
    const contentHash = normalizeContentHash(raw.contentHash, code, `entry ${id} contentHash`);
    const supersedes = normalizeIdList(raw.supersedes, code, `entry ${id} supersedes`);
    const contradicts = normalizeIdList(raw.contradicts, code, `entry ${id} contradicts`);

    const invalidFields = [];
    const updated = isoFromDateTime(raw.updatedAt);
    if (updated.invalid) invalidFields.push('updatedAt');
    const reviewedRaw = raw.reviewedAt !== undefined ? raw.reviewedAt : raw.lastReviewedAt;
    const reviewed = isoFromDateTime(reviewedRaw);
    if (reviewed.invalid) invalidFields.push('reviewedAt');
    const reviewAt = isoFromDateTime(raw.reviewAt);
    if (reviewAt.invalid) invalidFields.push('reviewAt');
    const expiresAt = isoFromDateTime(raw.expiresAt);
    if (expiresAt.invalid) invalidFields.push('expiresAt');
    if (invalidFields.length > 0) addDateIssue(dateIssues, 'entry', id, invalidFields, 'invalid_date');

    const expiredByStatus = status === 'expired';
    const expiredByDate = expiresAt.ms !== null && expiresAt.ms <= nowMs;

    entries.push({
      id,
      status,
      scope,
      scopeKey,
      topic,
      topicKey,
      trust,
      trustRank: trust === null ? 0 : CONTEXT_QUALITY_TRUST_RANK[trust],
      source,
      sourceState,
      updatedAtMs: updated.ms,
      reviewedAtMs: reviewed.ms,
      reviewAtMs: reviewAt.ms,
      expiresAtMs: expiresAt.ms,
      updatedAt: isoOrNull(updated.ms),
      reviewedAt: isoOrNull(reviewed.ms),
      reviewAt: isoOrNull(reviewAt.ms),
      expiresAt: isoOrNull(expiresAt.ms),
      reviewIntervalDays,
      pinned,
      authority,
      tokenEstimate,
      contentHash,
      supersedes,
      contradicts,
      expiredByStatus,
      expiredByDate,
      expired: expiredByStatus || expiredByDate,
      supersededBy: [],
      flags: new Set(),
      overriddenBy: null,
      duplicateOf: null,
      nearDuplicateOf: null,
      lowTrust: false,
      missingTrust: false,
      outdated: false,
      stale: false,
      overridden: false,
    });
  });

  return { entries, excluded, excludedReasonById };
}

function computeReviewState(entry, nowMs, policy, dateIssues) {
  if (entry.expired) return;
  let dueMs = null;
  let basis = null;
  if (entry.reviewAtMs !== null) {
    dueMs = entry.reviewAtMs;
    basis = 'reviewAt';
  } else if (entry.reviewedAtMs !== null) {
    dueMs = entry.reviewedAtMs + entry.reviewIntervalDays * DAY_MS;
    basis = 'reviewedAt';
  } else if (entry.updatedAtMs !== null) {
    dueMs = entry.updatedAtMs + entry.reviewIntervalDays * DAY_MS;
    basis = 'updatedAt';
  }
  const ageAnchorMs = entry.reviewedAtMs !== null ? entry.reviewedAtMs : entry.updatedAtMs;
  entry.reviewBasis = basis;
  entry.reviewDueMs = dueMs;
  entry.reviewAgeAnchorMs = ageAnchorMs;
  entry.outdated = dueMs !== null && dueMs <= nowMs;
  entry.overdueDays = entry.outdated ? round2((nowMs - dueMs) / DAY_MS) : 0;
  entry.ageDays = ageAnchorMs !== null ? daysBetween(ageAnchorMs, nowMs) : null;
  const ageExceeded = ageAnchorMs !== null && nowMs - ageAnchorMs > policy.staleAfterDays * DAY_MS;
  entry.stale = entry.outdated || ageExceeded;

  if (entry.reviewAtMs === null && entry.reviewedAtMs === null && entry.updatedAtMs === null) {
    addDateIssue(dateIssues, 'entry', entry.id, ['reviewedAt', 'reviewAt', 'updatedAt'], 'missing_review_basis');
  } else if (entry.reviewedAtMs === null && entry.updatedAtMs === null) {
    addDateIssue(dateIssues, 'entry', entry.id, ['reviewedAt', 'updatedAt'], 'missing_review_history');
  }
}

function entryMeta(entry) {
  return {
    id: entry.id,
    topic: entry.topic,
    scope: entry.scope,
    scopeKey: entry.scopeKey,
    trust: entry.trust,
    source: entry.source,
    updatedAt: entry.updatedAt,
    reviewedAt: entry.reviewedAt,
    reviewAt: entry.reviewAt,
    expiresAt: entry.expiresAt,
    pinned: entry.pinned,
    authority: entry.authority,
    tokenEstimate: entry.tokenEstimate,
    contentHash: entry.contentHash,
    outdated: entry.outdated,
    stale: entry.stale,
  };
}

function requirementMeta(req) {
  return {
    id: req.id,
    topic: req.topic,
    scope: req.scope,
    scopeKey: req.scopeKey,
    source: req.source,
    authorized: true,
    authorizedBy: req.authorizedBy,
    authorizedAt: req.authorizedAt,
    updatedAt: req.updatedAt,
    reviewedAt: req.reviewedAt,
    reviewAt: req.reviewAt,
    expiresAt: req.expiresAt,
    contentHash: req.contentHash,
    supersedes: req.supersedes,
    contradicts: req.contradicts,
  };
}

function parseRequirements(rawRequirements, nowMs, dateIssues) {
  if (!Array.isArray(rawRequirements)) fail('contextQuality/invalid-input', 'requirements must be an array');
  const seenIds = new Set();
  const current = [];
  const inactive = [];
  const code = 'contextQuality/invalid-requirement';

  rawRequirements.forEach((raw, index) => {
    if (!isPlainObject(raw)) fail(code, `requirement at index ${index} must be an object`);
    const id = requireNonEmptyString(raw.id, code, `requirement at index ${index} id`);
    if (seenIds.has(id)) fail('contextQuality/duplicate-requirement-id', `duplicate requirement id: ${id}`);
    seenIds.add(id);

    const status = raw.status === undefined || raw.status === null ? 'current' : raw.status;
    if (!['current', 'superseded', 'revoked', 'expired'].includes(status)) {
      fail(code, `requirement ${id} has an unsupported status`);
    }
    const { topic, topicKey } = normalizeTopic(raw.topic, code, `requirement ${id} topic`);
    const contentHash = normalizeContentHash(raw.contentHash, code, `requirement ${id} contentHash`);
    const { source } = normalizeSource(raw.source, code, `requirement ${id} source`);
    const scope = raw.scope === undefined || raw.scope === null ? null : normalizeScope(raw.scope, `requirement ${id} scope`);
    const authorizedBy = optionalStringOrNull(raw.authorizedBy, code, `requirement ${id} authorizedBy`);
    const supersedes = normalizeIdList(raw.supersedes, code, `requirement ${id} supersedes`);
    const contradicts = normalizeIdList(raw.contradicts, code, `requirement ${id} contradicts`);

    const invalidFields = [];
    const updated = isoFromDateTime(raw.updatedAt);
    if (updated.invalid) invalidFields.push('updatedAt');
    const authorized = isoFromDateTime(raw.authorizedAt);
    if (authorized.invalid) invalidFields.push('authorizedAt');
    const reviewedRaw = raw.reviewedAt !== undefined ? raw.reviewedAt : raw.lastReviewedAt;
    const reviewed = isoFromDateTime(reviewedRaw);
    if (reviewed.invalid) invalidFields.push('reviewedAt');
    const reviewAt = isoFromDateTime(raw.reviewAt);
    if (reviewAt.invalid) invalidFields.push('reviewAt');
    const expiresAt = isoFromDateTime(raw.expiresAt);
    if (expiresAt.invalid) invalidFields.push('expiresAt');
    if (invalidFields.length > 0) addDateIssue(dateIssues, 'requirement', id, invalidFields, 'invalid_date');

    const expiredByDate = expiresAt.ms !== null && expiresAt.ms <= nowMs;
    const isCurrent = raw.authorized === true && status === 'current' && !expiredByDate;
    if (!isCurrent) {
      let reason = 'not_authorized';
      if (raw.authorized === true) {
        if (status !== 'current') reason = `status_${status}`;
        else if (expiredByDate) reason = 'expired';
      }
      inactive.push({ id, reason });
      return;
    }

    current.push({
      id,
      topic,
      topicKey,
      contentHash,
      source,
      scope,
      scopeKey: scope === null ? null : scopeKeyOf(scope),
      authorizedBy,
      authorizedAtMs: authorized.ms,
      updatedAtMs: updated.ms,
      reviewedAtMs: reviewed.ms,
      reviewAtMs: reviewAt.ms,
      expiresAtMs: expiresAt.ms,
      authorizedAt: isoOrNull(authorized.ms),
      updatedAt: isoOrNull(updated.ms),
      reviewedAt: isoOrNull(reviewed.ms),
      reviewAt: isoOrNull(reviewAt.ms),
      expiresAt: isoOrNull(expiresAt.ms),
      supersedes,
      contradicts,
    });
  });

  return { current, inactive };
}

function pickBestEntry(entries) {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.trustRank !== b.trustRank) return b.trustRank - a.trustRank;
    const aTouch = Math.max(a.reviewedAtMs ?? -Infinity, a.updatedAtMs ?? -Infinity);
    const bTouch = Math.max(b.reviewedAtMs ?? -Infinity, b.updatedAtMs ?? -Infinity);
    if (aTouch !== bTouch) return bTouch - aTouch;
    return compareStrings(a.id, b.id);
  })[0];
}

export function createContextQualityMonitor(options = {}) {
  if (!isPlainObject(options)) fail('contextQuality/invalid-options', 'monitor options must be an object');
  const allowed = new Set(['clock', 'now', 'reviewIntervalDays', 'staleAfterDays', 'lowTrustLevels']);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('contextQuality/invalid-options', `unsupported monitor option: ${key}`);
  }
  if (options.clock !== undefined && typeof options.clock !== 'function') {
    fail('contextQuality/invalid-options', 'clock must be a function');
  }
  const reviewIntervalDays = normalizeReviewInterval(
    options.reviewIntervalDays,
    DEFAULT_CONTEXT_QUALITY_POLICY.reviewIntervalDays,
    'contextQuality/invalid-options',
    'reviewIntervalDays',
  );
  const staleAfterDays = normalizeReviewInterval(
    options.staleAfterDays,
    DEFAULT_CONTEXT_QUALITY_POLICY.staleAfterDays,
    'contextQuality/invalid-options',
    'staleAfterDays',
  );
  let lowTrustLevels;
  if (options.lowTrustLevels === undefined) {
    lowTrustLevels = [...DEFAULT_CONTEXT_QUALITY_POLICY.lowTrustLevels];
  } else {
    if (!Array.isArray(options.lowTrustLevels)) fail('contextQuality/invalid-options', 'lowTrustLevels must be an array');
    lowTrustLevels = [];
    for (const level of options.lowTrustLevels) {
      if (typeof level !== 'string' || !CONTEXT_QUALITY_TRUST_LEVELS.includes(level)) {
        fail('contextQuality/invalid-options', 'lowTrustLevels must contain trust levels');
      }
      if (!lowTrustLevels.includes(level)) lowTrustLevels.push(level);
    }
  }
  const policy = Object.freeze({
    reviewIntervalDays,
    staleAfterDays,
    lowTrustLevels: Object.freeze(lowTrustLevels),
  });
  const clock = options.clock;
  const fixedNow = options.now;

  function assess(input) {
    if (!isPlainObject(input)) fail('contextQuality/invalid-input', 'assessment input must be an object');
    for (const key of Object.keys(input)) {
      if (!REQUESTED_CHECKS.includes(key)) fail('contextQuality/invalid-input', `unsupported input field: ${key}`);
    }
    if (input.requirements !== undefined && input.currentRequirements !== undefined) {
      fail('contextQuality/invalid-input', 'provide requirements or currentRequirements, not both');
    }
    if (input.retrievals !== undefined && input.retrievalMetadata !== undefined) {
      fail('contextQuality/invalid-input', 'provide retrievals or retrievalMetadata, not both');
    }
    const rawEntries = input.entries === undefined ? [] : input.entries;
    if (!Array.isArray(rawEntries)) fail('contextQuality/invalid-input', 'entries must be an array');
    const rawRequirements = input.requirements ?? input.currentRequirements ?? [];
    const rawRetrievals = input.retrievals ?? input.retrievalMetadata ?? [];
    const coverageInput = input.coverage === undefined ? {} : input.coverage;
    if (!isPlainObject(coverageInput)) fail('contextQuality/invalid-coverage', 'coverage must be an object');
    for (const key of Object.keys(coverageInput)) {
      if (!['expectedTopics', 'expectedScopes', 'minEntriesPerScope'].includes(key)) {
        fail('contextQuality/invalid-coverage', `unsupported coverage field: ${key}`);
      }
    }

    let nowMs;
    if (clock !== undefined) {
      const value = clock();
      if (value instanceof Date) nowMs = value.getTime();
      else if (typeof value === 'number') nowMs = value;
      else if (typeof value === 'string') nowMs = Date.parse(value);
      else nowMs = NaN;
      if (!Number.isFinite(nowMs)) fail('contextQuality/invalid-options', 'clock must return a valid Date, epoch ms or ISO string');
    } else if (fixedNow !== undefined) {
      const value = fixedNow instanceof Date ? fixedNow.getTime() : (typeof fixedNow === 'number' ? fixedNow : (typeof fixedNow === 'string' ? Date.parse(fixedNow) : NaN));
      if (!Number.isFinite(value)) fail('contextQuality/invalid-options', 'now must be a valid Date, epoch ms or ISO string');
      nowMs = value;
    } else {
      fail('contextQuality/missing-clock', 'an injected clock function or now value is required');
    }
    nowMs = Math.trunc(nowMs);

    return buildReport({ input, rawEntries, rawRequirements, rawRetrievals, coverageInput, nowMs, policy });
  }

  return Object.freeze({
    schema: CONTEXT_QUALITY_MONITOR_SCHEMA,
    policy,
    assess,
  });
}

/**
 * Convenience wrapper: a one-shot monitor with explicit injected clock.
 * `options` accepts the same clock/policy fields as createContextQualityMonitor.
 */
export function assessContextQuality(input, options = {}) {
  return createContextQualityMonitor(options).assess(input);
}

function buildReport({ input, rawEntries, rawRequirements, rawRetrievals, coverageInput, nowMs, policy }) {
  const assessedAt = new Date(nowMs).toISOString();
  const dateIssues = new Map();
  const parsed = parseEntries(rawEntries, nowMs, policy, dateIssues);
  const entries = parsed.entries;
  const excluded = parsed.excluded;
  const excludedReasonById = parsed.excludedReasonById;
  const requirementsParsed = parseRequirements(rawRequirements, nowMs, dateIssues);
  const currentRequirements = requirementsParsed.current;
  const inactiveRequirements = requirementsParsed.inactive;

  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  const active = entries.filter((entry) => !entry.expired);
  const activeById = new Map(active.map((entry) => [entry.id, entry]));
  const expiredEntries = entries.filter((entry) => entry.expired);

  // ---- supersession (explicit id links from active approved entries) ----
  const supersededByMap = new Map();
  for (const entry of active) {
    for (const targetId of entry.supersedes) {
      if (targetId === entry.id) continue;
      if (!activeById.has(targetId)) continue;
      if (!supersededByMap.has(targetId)) supersededByMap.set(targetId, new Set());
      supersededByMap.get(targetId).add(entry.id);
    }
  }
  for (const entry of active) {
    const supersededBy = supersededByMap.get(entry.id);
    entry.supersededBy = supersededBy ? sortStrings(supersededBy) : [];
  }

  // ---- review scheduling / staleness / trust ----
  for (const entry of active) computeReviewState(entry, nowMs, policy, dateIssues);
  for (const entry of active) {
    entry.missingTrust = entry.trust === null;
    entry.lowTrust = entry.trust === null || policy.lowTrustLevels.includes(entry.trust);
    if (entry.outdated) entry.flags.add('outdated');
    else if (entry.stale) entry.flags.add('stale');
    if (entry.lowTrust) entry.flags.add('low_trust');
    if (entry.sourceState !== 'available') entry.flags.add('missing_evidence');
    if (entry.supersededBy.length > 0) entry.flags.add('superseded');
    if (!entry.topic) entry.flags.add('missing_topic');
  }
  for (const entry of expiredEntries) entry.flags.add('expired');
  for (const record of dateIssues.values()) {
    if (record.entity !== 'entry') continue;
    const entry = entriesById.get(record.id);
    if (entry && !entry.expired) entry.flags.add('unknown_dates');
  }

  // ---- findings: outdated / stale-low-trust / missing evidence / expired / superseded ----
  const outdated = active
    .filter((entry) => entry.outdated)
    .map((entry) => ({
      id: entry.id,
      topic: entry.topic,
      scope: entry.scope,
      scopeKey: entry.scopeKey,
      trust: entry.trust,
      source: entry.source,
      updatedAt: entry.updatedAt,
      reviewedAt: entry.reviewedAt,
      reviewAt: entry.reviewAt,
      reviewIntervalDays: entry.reviewIntervalDays,
      reviewBasis: entry.reviewBasis,
      dueAt: isoOrNull(entry.reviewDueMs),
      ageDays: entry.ageDays,
      overdueDays: entry.overdueDays,
      pinned: entry.pinned,
      authority: entry.authority,
      tokenEstimate: entry.tokenEstimate,
      contentHash: entry.contentHash,
    }))
    .sort((a, b) => compareStrings(a.id, b.id));

  const staleLowTrust = active
    .filter((entry) => entry.flags.has('outdated') || entry.flags.has('stale') || entry.flags.has('low_trust'))
    .map((entry) => {
      const reasons = [];
      if (entry.flags.has('outdated')) reasons.push('outdated');
      else if (entry.flags.has('stale')) reasons.push('stale');
      if (entry.missingTrust) reasons.push('missing_trust');
      else if (entry.lowTrust) reasons.push('low_trust');
      return {
        id: entry.id,
        topic: entry.topic,
        scope: entry.scope,
        scopeKey: entry.scopeKey,
        trust: entry.trust,
        reasons,
        ageDays: entry.ageDays,
        outdated: entry.outdated,
        stale: entry.stale,
        pinned: entry.pinned,
        authority: entry.authority,
        tokenEstimate: entry.tokenEstimate,
      };
    })
    .sort((a, b) => compareStrings(a.id, b.id));

  const missingEvidence = active
    .filter((entry) => entry.sourceState !== 'available')
    .map((entry) => ({
      id: entry.id,
      topic: entry.topic,
      scope: entry.scope,
      scopeKey: entry.scopeKey,
      reason: MISSING_EVIDENCE_REASON[entry.sourceState] ?? 'missing_source',
      source: entry.source,
      trust: entry.trust,
      updatedAt: entry.updatedAt,
      reviewedAt: entry.reviewedAt,
      pinned: entry.pinned,
      tokenEstimate: entry.tokenEstimate,
    }))
    .sort((a, b) => compareStrings(a.id, b.id));

  const expired = expiredEntries
    .map((entry) => ({
      id: entry.id,
      topic: entry.topic,
      scope: entry.scope,
      scopeKey: entry.scopeKey,
      trust: entry.trust,
      source: entry.source,
      status: entry.status,
      expiresAt: entry.expiresAt,
      expiredBy: entry.expiredByStatus && entry.expiredByDate
        ? 'status_and_date'
        : (entry.expiredByStatus ? 'status' : 'date'),
      expiredDays: entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs
        ? round2((nowMs - entry.expiresAtMs) / DAY_MS)
        : null,
      pinned: entry.pinned,
      authority: entry.authority,
      tokenEstimate: entry.tokenEstimate,
      contentHash: entry.contentHash,
    }))
    .sort((a, b) => compareStrings(a.id, b.id));

  const superseded = active
    .filter((entry) => entry.supersededBy.length > 0)
    .map((entry) => ({ ...entryMeta(entry), supersededBy: entry.supersededBy }))
    .sort((a, b) => compareStrings(a.id, b.id));

  // ---- current requirements vs memory, and memory-vs-memory contradictions ----
  const current = active.filter((entry) => entry.supersededBy.length === 0);
  const currentById = new Map(current.map((entry) => [entry.id, entry]));
  const entriesByTopic = new Map();
  for (const entry of current) {
    if (!entry.topicKey) continue;
    if (!entriesByTopic.has(entry.topicKey)) entriesByTopic.set(entry.topicKey, []);
    entriesByTopic.get(entry.topicKey).push(entry);
  }
  const reqByTopic = new Map();
  for (const req of currentRequirements) {
    if (!req.topicKey) continue;
    if (!reqByTopic.has(req.topicKey)) reqByTopic.set(req.topicKey, []);
    reqByTopic.get(req.topicKey).push(req);
  }

  const overriddenIds = new Set();
  const memoryConflictIds = new Set();
  const conflictingWithRequirementIds = new Set();
  const contradictions = [];
  const requirementConflictRequirementIds = new Set();
  const allTopics = sortStrings(new Set([...entriesByTopic.keys(), ...reqByTopic.keys()]));

  for (const topicKey of allTopics) {
    const allReqs = reqByTopic.get(topicKey) ?? [];
    if (allReqs.length === 0) continue;
    const topicEntries = entriesByTopic.get(topicKey) ?? [];
    const requirementGroups = new Map();
    for (const req of allReqs) {
      const groupKey = req.scopeKey === null ? '\u0000global' : req.scopeKey;
      if (!requirementGroups.has(groupKey)) requirementGroups.set(groupKey, { scopeKey: req.scopeKey, reqs: [] });
      requirementGroups.get(groupKey).reqs.push(req);
    }
    for (const group of [...requirementGroups.values()].sort((a, b) => compareStrings(a.scopeKey ?? '', b.scopeKey ?? ''))) {
      const reqs = group.reqs;
      // A scoped requirement only overrides memory in its own scope; a global
      // requirement (no scope) applies wherever the topic occurs.
      const scopeEntries = group.scopeKey === null
        ? topicEntries
        : topicEntries.filter((entry) => entry.scopeKey === group.scopeKey);
      const explicitIds = new Set();
      for (const req of reqs) {
        for (const id of req.supersedes) explicitIds.add(id);
        for (const id of req.contradicts) explicitIds.add(id);
      }
      const conflictMap = new Map();
      for (const req of reqs) {
        for (const entry of scopeEntries) {
          if (explicitIds.has(entry.id)) {
            conflictMap.set(entry.id, entry);
          } else if (req.contentHash && entry.contentHash && req.contentHash !== entry.contentHash) {
            conflictMap.set(entry.id, entry);
          }
        }
      }
      for (const id of explicitIds) {
        const entry = currentById.get(id);
        if (entry) conflictMap.set(id, entry);
      }
      const topicLabel = reqs[0].topic;
      const topics = sortStrings(new Set([
        ...reqs.map((req) => req.topic).filter(Boolean),
        ...[...conflictMap.values()].map((entry) => entry.topic).filter(Boolean),
      ]));
      const conflictEntries = [...conflictMap.values()].sort((a, b) => compareStrings(a.id, b.id));

      const reqHashes = new Set(reqs.map((req) => req.contentHash).filter(Boolean));
      if (reqHashes.size > 1) {
        const sortedReqs = [...reqs].sort(requirementWinnerOrder);
        contradictions.push({
          kind: 'current_requirement_conflict',
          topic: topicLabel,
          topics,
          priority: 'current_requirement',
          priorityRank: 0,
          resolution: 'unresolved_owner_review',
          winnerType: null,
          winnerId: null,
          requirements: sortedReqs.map(requirementMeta),
          entries: conflictEntries.map(entryMeta),
          recommendedAction: 'review_requirements',
        });
        for (const req of reqs) requirementConflictRequirementIds.add(req.id);
        for (const entry of conflictEntries) conflictingWithRequirementIds.add(entry.id);
      } else if (conflictEntries.length > 0) {
        const sortedReqs = [...reqs].sort(requirementWinnerOrder);
        const winner = sortedReqs[0];
        contradictions.push({
          kind: 'current_requirement_overrides_memory',
          topic: topicLabel,
          topics,
          priority: 'current_requirement',
          priorityRank: 0,
          resolution: 'current_requirement_wins',
          winnerType: 'current_requirement',
          winnerId: winner.id,
          requirement: requirementMeta(winner),
          requirements: sortedReqs.map(requirementMeta),
          entries: conflictEntries.map(entryMeta),
          recommendedAction: 'review_or_expire_memory',
        });
        for (const entry of conflictEntries) {
          overriddenIds.add(entry.id);
          entry.overridden = true;
          if (entry.overriddenBy === null) entry.overriddenBy = winner.id;
        }
      }
    }
  }

  // Requirements without a topic can only contradict via explicit ids.
  for (const req of currentRequirements) {
    if (req.topicKey) continue;
    const ids = sortStrings(new Set([...req.supersedes, ...req.contradicts]));
    const conflictEntries = ids.map((id) => currentById.get(id)).filter(Boolean);
    if (conflictEntries.length === 0) continue;
    const topics = sortStrings(new Set(conflictEntries.map((entry) => entry.topic).filter(Boolean)));
    contradictions.push({
      kind: 'current_requirement_overrides_memory',
      topic: null,
      topics,
      priority: 'current_requirement',
      priorityRank: 0,
      resolution: 'current_requirement_wins',
      winnerType: 'current_requirement',
      winnerId: req.id,
      requirement: requirementMeta(req),
      requirements: [requirementMeta(req)],
      entries: conflictEntries.map(entryMeta),
      recommendedAction: 'review_or_expire_memory',
    });
    for (const entry of conflictEntries) {
      overriddenIds.add(entry.id);
      entry.overridden = true;
      entry.overriddenBy = entry.overriddenBy === null ? req.id : entry.overriddenBy;
    }
  }

  // Memory-vs-memory conflicts: same topic with differing hashes, or explicit contradicts ids.
  const conflictCandidates = current.filter((entry) => !overriddenIds.has(entry.id));
  const parent = new Map(conflictCandidates.map((entry) => [entry.id, entry.id]));
  const findRoot = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let cursor = id;
    while (parent.get(cursor) !== cursor) {
      const next = parent.get(cursor);
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent.set(compareStrings(ra, rb) <= 0 ? rb : ra, compareStrings(ra, rb) <= 0 ? ra : rb);
  };
  const candidateByTopic = new Map();
  for (const entry of conflictCandidates) {
    if (!entry.topicKey) continue;
    const key = `${entry.scopeKey}\u0000${entry.topicKey}`;
    if (!candidateByTopic.has(key)) candidateByTopic.set(key, []);
    candidateByTopic.get(key).push(entry);
  }
  for (const group of candidateByTopic.values()) {
    const hashes = new Set(group.map((entry) => entry.contentHash).filter(Boolean));
    if (hashes.size > 1) {
      for (let i = 1; i < group.length; i += 1) union(group[0].id, group[i].id);
    }
  }
  for (const entry of conflictCandidates) {
    for (const targetId of entry.contradicts) {
      if (parent.has(targetId) && targetId !== entry.id) union(entry.id, targetId);
    }
  }
  const components = new Map();
  for (const entry of conflictCandidates) {
    const root = findRoot(entry.id);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(entry);
  }
  for (const component of components.values()) {
    if (component.length < 2) continue;
    const sorted = [...component].sort((a, b) => compareStrings(a.id, b.id));
    const topicValues = sortStrings(new Set(sorted.map((entry) => entry.topic).filter(Boolean)));
    const topic = topicValues.length === 1 ? topicValues[0] : null;
    contradictions.push({
      kind: 'memory_conflict',
      topic,
      topics: topicValues,
      priority: 'owner_review_required',
      priorityRank: 1,
      resolution: 'unresolved_owner_review',
      winnerType: null,
      winnerId: null,
      requirement: null,
      requirements: [],
      entries: sorted.map(entryMeta),
      recommendedAction: 'review_memory',
    });
    for (const entry of sorted) memoryConflictIds.add(entry.id);
  }

  contradictions.sort((a, b) => {
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    const rank = (c) => (c.kind === 'current_requirement_conflict' ? 0 : c.kind === 'current_requirement_overrides_memory' ? 1 : 2);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const topicCompare = compareStrings(a.topic ?? '', b.topic ?? '');
    if (topicCompare !== 0) return topicCompare;
    const aIds = a.entries.map((entry) => entry.id).join(',');
    const bIds = b.entries.map((entry) => entry.id).join(',');
    if (aIds !== bIds) return compareStrings(aIds, bIds);
    const aReqs = a.requirements.map((req) => req.id).join(',');
    const bReqs = b.requirements.map((req) => req.id).join(',');
    return compareStrings(aReqs, bReqs);
  });
  contradictions.forEach((record, index) => {
    record.contradictionId = `contradiction-${String(index + 1).padStart(4, '0')}`;
  });
  for (const id of overriddenIds) conflictingWithRequirementIds.add(id);
  for (const id of memoryConflictIds) conflictingWithRequirementIds.add(id);
  for (const id of conflictingWithRequirementIds) {
    const entry = entriesById.get(id);
    if (entry && !entry.expired) entry.flags.add('contradictory');
  }

  // ---- duplicates ----
  const dedupeCandidates = current.filter((entry) => !overriddenIds.has(entry.id));
  const exactGroups = new Map();
  for (const entry of dedupeCandidates) {
    if (!entry.contentHash) continue;
    const key = `${entry.scopeKey}\u0000${entry.contentHash}`;
    if (!exactGroups.has(key)) exactGroups.set(key, []);
    exactGroups.get(key).push(entry);
  }
  const exactDuplicates = [];
  for (const group of [...exactGroups.values()].filter((items) => items.length > 1)) {
    const keep = pickBestEntry(group);
    const duplicates = sortStrings(group.filter((entry) => entry.id !== keep.id).map((entry) => entry.id));
    const tokenEstimate = group.reduce((sum, entry) => sum + entry.tokenEstimate, 0);
    const recoverableTokens = group
      .filter((entry) => entry.id !== keep.id)
      .reduce((sum, entry) => sum + entry.tokenEstimate, 0);
    exactDuplicates.push({
      kind: 'exact_hash',
      scope: keep.scope,
      scopeKey: keep.scopeKey,
      contentHash: keep.contentHash,
      topics: sortStrings(new Set(group.map((entry) => entry.topic).filter(Boolean))),
      entryIds: sortStrings(group.map((entry) => entry.id)),
      keepId: keep.id,
      duplicateIds: duplicates,
      tokenEstimate,
      recoverableTokens,
    });
    for (const id of duplicates) {
      const entry = entriesById.get(id);
      entry.flags.add('duplicate');
      entry.duplicateOf = keep.id;
    }
  }
  exactDuplicates.sort((a, b) => compareStrings(a.scopeKey, b.scopeKey) || compareStrings(a.contentHash, b.contentHash));
  exactDuplicates.forEach((group, index) => {
    group.groupId = `exact-${String(index + 1).padStart(4, '0')}`;
  });

  const nearGroupsByKey = new Map();
  for (const entry of dedupeCandidates) {
    if (!entry.topicKey) continue;
    const key = `${entry.scopeKey}\u0000${entry.topicKey}`;
    if (!nearGroupsByKey.has(key)) nearGroupsByKey.set(key, []);
    nearGroupsByKey.get(key).push(entry);
  }
  const nearDuplicates = [];
  for (const group of [...nearGroupsByKey.values()].filter((items) => items.length > 1)) {
    const hashGroups = new Map();
    for (const entry of group) {
      const hashKey = entry.contentHash ? `h:${entry.contentHash}` : `m:${entry.id}`;
      if (!hashGroups.has(hashKey)) hashGroups.set(hashKey, []);
      hashGroups.get(hashKey).push(entry);
    }
    if (hashGroups.size < 2) continue;
    const representatives = [...hashGroups.values()].map(pickBestEntry);
    if (representatives.length < 2) continue;
    const keep = pickBestEntry(representatives);
    const candidateIds = sortStrings(representatives.filter((entry) => entry.id !== keep.id).map((entry) => entry.id));
    const tokenEstimate = group.reduce((sum, entry) => sum + entry.tokenEstimate, 0);
    const possibleSavingsTokens = representatives
      .filter((entry) => entry.id !== keep.id)
      .reduce((sum, entry) => sum + entry.tokenEstimate, 0);
    nearDuplicates.push({
      kind: 'near_duplicate_topic',
      scope: keep.scope,
      scopeKey: keep.scopeKey,
      topic: keep.topic,
      contentHashes: sortStrings(new Set(group.map((entry) => entry.contentHash).filter(Boolean))),
      entryIds: sortStrings(group.map((entry) => entry.id)),
      keepId: keep.id,
      candidateIds,
      tokenEstimate,
      possibleSavingsTokens,
    });
    for (const id of candidateIds) {
      const entry = entriesById.get(id);
      entry.flags.add('near_duplicate');
      entry.nearDuplicateOf = keep.id;
    }
  }
  nearDuplicates.sort((a, b) => (
    compareStrings(a.scopeKey, b.scopeKey) ||
    compareStrings(a.topic ?? '', b.topic ?? '') ||
    compareStrings(a.keepId, b.keepId)
  ));
  nearDuplicates.forEach((group, index) => {
    group.groupId = `near-${String(index + 1).padStart(4, '0')}`;
  });

  const crossScopeGroups = new Map();
  for (const entry of dedupeCandidates) {
    if (!entry.contentHash) continue;
    if (!crossScopeGroups.has(entry.contentHash)) crossScopeGroups.set(entry.contentHash, []);
    crossScopeGroups.get(entry.contentHash).push(entry);
  }
  const crossScopeDuplicates = [];
  for (const group of crossScopeGroups.values()) {
    const scopeKeys = sortStrings(new Set(group.map((entry) => entry.scopeKey)));
    if (scopeKeys.length < 2) continue;
    crossScopeDuplicates.push({
      kind: 'cross_scope_hash',
      contentHash: group[0].contentHash,
      entryIds: sortStrings(group.map((entry) => entry.id)),
      scopeKeys,
    });
  }
  crossScopeDuplicates.sort((a, b) => compareStrings(a.contentHash, b.contentHash));
  crossScopeDuplicates.forEach((group, index) => {
    group.groupId = `cross-${String(index + 1).padStart(4, '0')}`;
  });
  const duplicates = { exact: exactDuplicates, near: nearDuplicates, crossScope: crossScopeDuplicates };

  // ---- token impact (per scope, assessed approved + expired entries only) ----
  const tokenImpact = buildTokenImpact(entries, policy);
  const retrievedScopeSummary = buildRetrievedScopeSummary(rawRetrievals, entriesById, excludedReasonById, nowMs);

  // ---- unknown date records ----
  const unknownDates = [...dateIssues.values()]
    .map((record) => ({
      entity: record.entity,
      id: record.id,
      fields: sortStrings(record.fields),
      reasons: sortStrings(record.reasons),
    }))
    .sort((a, b) => compareStrings(a.entity, b.entity) || compareStrings(a.id, b.id));

  // ---- coverage gaps ----
  const coverageGaps = buildCoverageGaps({
    coverageInput,
    current,
    currentRequirements,
    entriesById,
    retrievedScopeSummary,
  });

  // ---- corrections (pure descriptors, never applied) ----
  const corrections = buildCorrections({
    entries,
    active,
    excluded,
    overriddenIds,
    memoryConflictIds,
    conflictingWithRequirementIds,
    requirementConflictRequirementIds,
    duplicates,
    dateIssues,
    retrievedScopeSummary,
    assessedAt,
    policy,
  });

  const reindexIds = new Set(retrievedScopeSummary.ineligibleEntryIds);
  const rebuildIndexRecommended = reindexIds.size > 0;

  const excludedCounts = { deleted: 0, revoked: 0, proposed: 0, excluded: 0 };
  for (const item of excluded) {
    excludedCounts[item.reason] = (excludedCounts[item.reason] ?? 0) + 1;
  }

  const contradictoryIds = new Set([
    ...overriddenIds,
    ...memoryConflictIds,
    ...conflictingWithRequirementIds,
  ]);
  const lowTrustCount = active.filter((entry) => entry.lowTrust).length;
  const missingTrustCount = active.filter((entry) => entry.missingTrust).length;
  const staleCount = active.filter((entry) => entry.stale).length;

  const issueCounts = {
    outdated: outdated.length,
    expired: expired.length,
    missingEvidence: missingEvidence.length,
    superseded: superseded.length,
    lowTrust: lowTrustCount,
    missingTrust: missingTrustCount,
    stale: staleCount,
    unknownDates: unknownDates.length,
    contradictoryEntries: contradictoryIds.size,
    contradictionGroups: contradictions.length,
    exactDuplicateGroups: exactDuplicates.length,
    nearDuplicateGroups: nearDuplicates.length,
    crossScopeDuplicateGroups: crossScopeDuplicates.length,
    coverageGaps: coverageGaps.length,
    corrections: corrections.length,
  };

  const reportCore = {
    schema: CONTEXT_QUALITY_SCHEMA,
    version: CONTEXT_QUALITY_VERSION,
    assessedAt,
    readOnly: true,
    autoApply: false,
    policy: {
      reviewIntervalDays: policy.reviewIntervalDays,
      staleAfterDays: policy.staleAfterDays,
      lowTrustLevels: [...policy.lowTrustLevels],
    },
    summary: {
      entries: rawEntries.length,
      assessedEntries: entries.length,
      excludedEntries: excludedCounts,
      issueCounts,
      tokenImpact: {
        tokens: tokenImpact.totals.tokens,
        activeTokens: tokenImpact.totals.activeTokens,
        flaggedTokens: tokenImpact.totals.flaggedTokens,
        recoverableTokens: tokenImpact.totals.recoverableTokens,
        cleanTokens: tokenImpact.totals.cleanTokens,
      },
      retrieval: {
        retrievals: retrievedScopeSummary.totals.retrievals,
        returnedRefs: retrievedScopeSummary.totals.returnedRefs,
        ignoredRefs: retrievedScopeSummary.totals.ignoredRefs,
        tokens: retrievedScopeSummary.totals.tokens,
        flaggedTokens: retrievedScopeSummary.totals.flaggedTokens,
        recoverableTokens: retrievedScopeSummary.totals.recoverableTokens,
      },
      rebuildIndexRecommended,
    },
    outdated,
    expired,
    missingEvidence,
    superseded,
    staleLowTrust,
    unknownDates,
    contradictions,
    duplicates,
    tokenImpact,
    retrievedScopeSummary,
    coverageGaps,
    currentRequirements: [...currentRequirements]
      .sort((a, b) => compareStrings(a.id, b.id))
      .map(requirementMeta),
    ignoredRequirements: [...inactiveRequirements].sort((a, b) => compareStrings(a.id, b.id)),
    corrections,
    excluded: [...excluded].sort((a, b) => compareStrings(a.id, b.id)),
    audit: buildAudit({ assessedAt, rawEntries, entries, excluded, corrections }),
  };

  const digest = `sha256:${createHash('sha256').update(stableStringify(reportCore)).digest('hex')}`;
  return deepFreeze({ ...reportCore, digest });
}

function requirementWinnerOrder(a, b) {
  const aAt = a.authorizedAtMs ?? -Infinity;
  const bAt = b.authorizedAtMs ?? -Infinity;
  if (aAt !== bAt) return bAt - aAt;
  return compareStrings(a.id, b.id);
}

function buildTokenImpact(entries, policy) {
  const byScopeMap = new Map();
  const totals = {
    scopeCount: 0,
    entryCount: 0,
    tokens: 0,
    activeEntryCount: 0,
    activeTokens: 0,
    expiredTokens: 0,
    flaggedTokens: 0,
    cleanTokens: 0,
    recoverableTokens: 0,
    tokensByIssue: emptyIssueCounters(),
    issueCounts: emptyIssueCounters(),
    recoverableEntryIds: [],
  };
  const recoverableIds = new Set();

  for (const entry of entries) {
    let bucket = byScopeMap.get(entry.scopeKey);
    if (!bucket) {
      bucket = {
        scopeKey: entry.scopeKey,
        scope: entry.scope,
        entryCount: 0,
        tokens: 0,
        activeEntryCount: 0,
        activeTokens: 0,
        expiredTokens: 0,
        flaggedTokens: 0,
        cleanTokens: 0,
        recoverableTokens: 0,
        tokensByIssue: emptyIssueCounters(),
        issueCounts: emptyIssueCounters(),
        recoverableEntryIds: [],
      };
      byScopeMap.set(entry.scopeKey, bucket);
    }
    const tokens = entry.tokenEstimate;
    const flags = [...entry.flags];
    bucket.entryCount += 1;
    bucket.tokens += tokens;
    totals.entryCount += 1;
    totals.tokens += tokens;
    if (!entry.expired) {
      bucket.activeEntryCount += 1;
      bucket.activeTokens += tokens;
      totals.activeEntryCount += 1;
      totals.activeTokens += tokens;
    } else {
      bucket.expiredTokens += tokens;
      totals.expiredTokens += tokens;
    }
    if (flags.length > 0) {
      bucket.flaggedTokens += tokens;
      totals.flaggedTokens += tokens;
    } else {
      bucket.cleanTokens += tokens;
      totals.cleanTokens += tokens;
    }
    for (const flag of flags) {
      addIssueCounter(bucket.tokensByIssue, flag, tokens);
      addIssueCounter(totals.tokensByIssue, flag, tokens);
      addIssueCounter(bucket.issueCounts, flag, 1);
      addIssueCounter(totals.issueCounts, flag, 1);
    }
    if (entry.flags.has('expired') || entry.flags.has('superseded') || entry.flags.has('duplicate')) {
      bucket.recoverableTokens += tokens;
      totals.recoverableTokens += tokens;
      bucket.recoverableEntryIds.push(entry.id);
      recoverableIds.add(entry.id);
    }
  }

  const byScope = [...byScopeMap.values()]
    .map((bucket) => ({
      ...bucket,
      recoverableEntryIds: sortStrings(bucket.recoverableEntryIds),
    }))
    .sort((a, b) => compareStrings(a.scopeKey, b.scopeKey));
  totals.scopeCount = byScope.length;
  totals.recoverableEntryIds = sortStrings(recoverableIds);
  return { byScope, totals };
}

function normalizeRetrieval(raw, index, seenIds) {
  const code = 'contextQuality/invalid-retrieval';
  if (!isPlainObject(raw)) fail(code, `retrieval at index ${index} must be an object`);
  let id;
  if (raw.id === undefined || raw.id === null) id = `retrieval-${String(index + 1).padStart(4, '0')}`;
  else id = requireNonEmptyString(raw.id, code, `retrieval at index ${index} id`);
  if (seenIds.has(id)) fail(code, `duplicate retrieval id: ${id}`);
  seenIds.add(id);

  const scope = normalizeScope(raw.scope, `retrieval ${id} scope`);
  if (raw.entryIds !== undefined && !Array.isArray(raw.entryIds)) fail(code, `retrieval ${id} entryIds must be an array`);
  const entryIds = raw.entryIds === undefined ? [] : raw.entryIds;
  const seenEntryIds = new Set();
  for (const entryId of entryIds) {
    if (typeof entryId !== 'string' || entryId.trim() === '') fail(code, `retrieval ${id} entryIds must contain non-empty string ids`);
    if (seenEntryIds.has(entryId.trim())) fail(code, `retrieval ${id} has a duplicate entry id`);
    seenEntryIds.add(entryId.trim());
  }
  const cleanIds = entryIds.map((entryId) => entryId.trim());

  let scopesById = null;
  if (raw.scopes !== undefined && raw.scopes !== null) {
    scopesById = new Map();
    if (Array.isArray(raw.scopes)) {
      if (raw.scopes.length !== cleanIds.length) fail(code, `retrieval ${id} scopes must align with entryIds`);
      cleanIds.forEach((entryId, position) => {
        scopesById.set(entryId, normalizeScope(raw.scopes[position], `retrieval ${id} scope for ${entryId}`));
      });
    } else if (isPlainObject(raw.scopes)) {
      for (const key of Object.keys(raw.scopes)) {
        if (!seenEntryIds.has(key)) fail(code, `retrieval ${id} scopes references an entry id not in entryIds`);
        scopesById.set(key, normalizeScope(raw.scopes[key], `retrieval ${id} scope for ${key}`));
      }
    } else {
      fail(code, `retrieval ${id} scopes must be an array or object`);
    }
  }

  let countsById = new Map();
  const rawCounts = raw.tokenCounts !== undefined ? raw.tokenCounts : raw.tokens;
  if (rawCounts !== undefined && rawCounts !== null) {
    if (Array.isArray(rawCounts)) {
      if (rawCounts.length !== cleanIds.length) fail(code, `retrieval ${id} tokenCounts must align with entryIds`);
      rawCounts.forEach((count, position) => {
        if (!Number.isInteger(count) || count < 0) fail(code, `retrieval ${id} tokenCounts must be non-negative integers`);
        countsById.set(cleanIds[position], count);
      });
    } else if (isPlainObject(rawCounts)) {
      for (const key of Object.keys(rawCounts)) {
        if (!seenEntryIds.has(key)) fail(code, `retrieval ${id} tokenCounts references an entry id not in entryIds`);
        const count = rawCounts[key];
        if (!Number.isInteger(count) || count < 0) fail(code, `retrieval ${id} tokenCounts must be non-negative integers`);
        countsById.set(key, count);
      }
    } else {
      fail(code, `retrieval ${id} tokenCounts must be an array or object`);
    }
  }

  let at = null;
  if (raw.at !== undefined && raw.at !== null && raw.at !== '') {
    const parsed = isoFromDateTime(raw.at);
    if (!parsed.invalid) at = isoOrNull(parsed.ms);
  }

  return { id, at, scope, scopeKey: scopeKeyOf(scope), entryIds: cleanIds, scopesById, countsById };
}

function buildRetrievedScopeSummary(rawRetrievals, entriesById, excludedReasonById, nowMs) {
  if (!Array.isArray(rawRetrievals)) fail('contextQuality/invalid-input', 'retrievals must be an array');
  const seenIds = new Set();
  const retrievals = rawRetrievals.map((raw, index) => normalizeRetrieval(raw, index, seenIds));
  const byScopeMap = new Map();
  const ignoredMap = new Map();
  const ineligibleIds = new Set();
  const totals = {
    retrievals: retrievals.length,
    returnedRefs: 0,
    ignoredRefs: 0,
    uniqueEntryCount: 0,
    tokens: 0,
    flaggedTokens: 0,
    cleanTokens: 0,
    recoverableTokens: 0,
    tokensByIssue: emptyIssueCounters(),
    issueCounts: emptyIssueCounters(),
  };
  const uniqueEntries = new Set();

  for (const retrieval of retrievals) {
    for (const entryId of retrieval.entryIds) {
      const entry = entriesById.get(entryId);
      if (!entry) {
        const excludedReason = excludedReasonById.get(entryId);
        const reason = excludedReason ?? 'unknown_entry';
        ignoredMap.set(`${entryId}\u0000${reason}`, { id: entryId, reason });
        totals.ignoredRefs += 1;
        ineligibleIds.add(entryId);
        continue;
      }
      const tokens = retrieval.countsById.has(entryId) ? retrieval.countsById.get(entryId) : entry.tokenEstimate;
      const scope = (retrieval.scopesById && retrieval.scopesById.get(entryId)) ?? entry.scope;
      const scopeKey = scopeKeyOf(scope);
      let bucket = byScopeMap.get(scopeKey);
      if (!bucket) {
        bucket = {
          scopeKey,
          scope,
          retrievalIds: new Set(),
          returnedRefs: 0,
          uniqueEntryIds: new Set(),
          tokens: 0,
          flaggedTokens: 0,
          cleanTokens: 0,
          recoverableTokens: 0,
          tokensByIssue: emptyIssueCounters(),
          issueCounts: emptyIssueCounters(),
        };
        byScopeMap.set(scopeKey, bucket);
      }
      totals.returnedRefs += 1;
      uniqueEntries.add(entryId);
      bucket.retrievalIds.add(retrieval.id);
      bucket.returnedRefs += 1;
      bucket.uniqueEntryIds.add(entryId);
      bucket.tokens += tokens;
      totals.tokens += tokens;
      if (entry.flags.size > 0) {
        bucket.flaggedTokens += tokens;
        totals.flaggedTokens += tokens;
      } else {
        bucket.cleanTokens += tokens;
        totals.cleanTokens += tokens;
      }
      for (const flag of entry.flags) {
        addIssueCounter(bucket.tokensByIssue, flag, tokens);
        addIssueCounter(totals.tokensByIssue, flag, tokens);
        addIssueCounter(bucket.issueCounts, flag, 1);
        addIssueCounter(totals.issueCounts, flag, 1);
      }
      if (entry.flags.has('expired') || entry.flags.has('superseded') || entry.flags.has('duplicate')) {
        bucket.recoverableTokens += tokens;
        totals.recoverableTokens += tokens;
      }
      if (entry.expired) ineligibleIds.add(entryId);
    }
  }

  const byScope = [...byScopeMap.values()]
    .map((bucket) => ({
      scopeKey: bucket.scopeKey,
      scope: bucket.scope,
      retrievalCount: bucket.retrievalIds.size,
      returnedRefs: bucket.returnedRefs,
      uniqueEntryCount: bucket.uniqueEntryIds.size,
      tokens: bucket.tokens,
      flaggedTokens: bucket.flaggedTokens,
      cleanTokens: bucket.cleanTokens,
      recoverableTokens: bucket.recoverableTokens,
      tokensByIssue: bucket.tokensByIssue,
      issueCounts: bucket.issueCounts,
    }))
    .sort((a, b) => compareStrings(a.scopeKey, b.scopeKey));

  totals.uniqueEntryCount = uniqueEntries.size;
  const ignored = [...ignoredMap.values()].sort((a, b) => compareStrings(a.id, b.id) || compareStrings(a.reason, b.reason));
  return {
    byScope,
    totals,
    ignored,
    ineligibleEntryIds: sortStrings(ineligibleIds),
    emptyRetrievalIds: retrievals.filter((retrieval) => retrieval.entryIds.length === 0).map((retrieval) => retrieval.id),
    retrievalScopes: retrievals.map((retrieval) => ({ id: retrieval.id, scope: retrieval.scope, scopeKey: retrieval.scopeKey })),
  };
}

function buildCoverageGaps({ coverageInput, current, currentRequirements, entriesById, retrievedScopeSummary }) {
  const gaps = [];
  const seen = new Set();
  const add = (gap) => {
    const key = stableStringify(gap);
    if (seen.has(key)) return;
    seen.add(key);
    gaps.push(gap);
  };

  const currentTopics = new Set(current.map((entry) => entry.topicKey).filter(Boolean));
  const currentScopes = new Map();
  for (const entry of current) {
    if (!currentScopes.has(entry.scopeKey)) currentScopes.set(entry.scopeKey, []);
    currentScopes.get(entry.scopeKey).push(entry);
  }

  const expectedTopics = coverageInput.expectedTopics ?? [];
  if (!Array.isArray(expectedTopics)) fail('contextQuality/invalid-coverage', 'coverage.expectedTopics must be an array');
  for (const rawTopic of expectedTopics) {
    if (typeof rawTopic !== 'string' || rawTopic.trim() === '') fail('contextQuality/invalid-coverage', 'coverage.expectedTopics must contain non-empty strings');
    const topic = rawTopic.trim();
    const topicKey = topic.toLowerCase().replace(/\s+/g, ' ');
    if (!currentTopics.has(topicKey)) {
      add({ kind: 'missing_expected_topic', topic, recommendedAction: 'add_memory' });
    }
  }

  const expectedScopes = coverageInput.expectedScopes ?? [];
  if (!Array.isArray(expectedScopes)) fail('contextQuality/invalid-coverage', 'coverage.expectedScopes must be an array');
  for (const rawScope of expectedScopes) {
    const scope = normalizeScope(rawScope, 'coverage.expectedScopes item');
    const scopeKey = scopeKeyOf(scope);
    if (!currentScopes.has(scopeKey)) {
      add({ kind: 'missing_expected_scope', scope, scopeKey, recommendedAction: 'add_memory' });
    }
  }

  let minEntriesPerScope = null;
  if (coverageInput.minEntriesPerScope !== undefined && coverageInput.minEntriesPerScope !== null) {
    if (!Number.isInteger(coverageInput.minEntriesPerScope) || coverageInput.minEntriesPerScope < 1) {
      fail('contextQuality/invalid-coverage', 'coverage.minEntriesPerScope must be a positive integer');
    }
    minEntriesPerScope = coverageInput.minEntriesPerScope;
  }
  if (minEntriesPerScope !== null) {
    for (const [scopeKey, scopedEntries] of currentScopes) {
      if (scopedEntries.length < minEntriesPerScope) {
        add({
          kind: 'scope_below_minimum_entries',
          scope: scopedEntries[0].scope,
          scopeKey,
          count: scopedEntries.length,
          minimum: minEntriesPerScope,
          recommendedAction: 'add_memory',
        });
      }
    }
  }

  for (const req of currentRequirements) {
    if (!req.topicKey) continue;
    const covered = req.scopeKey === null
      ? currentTopics.has(req.topicKey)
      : current.some((entry) => entry.scopeKey === req.scopeKey && entry.topicKey === req.topicKey);
    if (!covered) {
      add({
        kind: 'requirement_without_memory',
        topic: req.topic,
        requirementId: req.id,
        recommendedAction: 'add_memory_or_review_requirement',
      });
    }
  }

  for (const entry of current) {
    if (!entry.topic) add({ kind: 'entry_missing_topic', entryId: entry.id, recommendedAction: 'edit' });
  }

  for (const [scopeKey, scopedEntries] of currentScopes) {
    if (!scopedEntries.some((entry) => entry.flags.size === 0)) {
      add({
        kind: 'scope_without_healthy_memory',
        scope: scopedEntries[0].scope,
        scopeKey,
        recommendedAction: 'review_memory',
      });
    }
  }

  if (retrievedScopeSummary?.emptyRetrievalIds?.length) {
    for (const retrieval of retrievedScopeSummary.retrievalScopes ?? []) {
      if (retrievedScopeSummary.emptyRetrievalIds.includes(retrieval.id)) {
        add({
          kind: 'retrieval_without_eligible_entries',
          scope: retrieval.scope,
          scopeKey: retrieval.scopeKey,
          retrievalId: retrieval.id,
          recommendedAction: 'add_memory',
        });
      }
    }
  }

  return gaps.sort((a, b) => (
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.scopeKey ?? '', b.scopeKey ?? '') ||
    compareStrings(a.topic ?? '', b.topic ?? '') ||
    compareStrings(a.entryId ?? '', b.entryId ?? '') ||
    compareStrings(a.requirementId ?? '', b.requirementId ?? '') ||
    compareStrings(a.retrievalId ?? '', b.retrievalId ?? '')
  ));
}

function buildCorrections({
  entries,
  active,
  excluded,
  overriddenIds,
  memoryConflictIds,
  conflictingWithRequirementIds,
  requirementConflictRequirementIds,
  duplicates,
  dateIssues,
  retrievedScopeSummary,
  assessedAt,
  policy,
}) {
  const specs = [];
  const seen = new Set();
  const add = (action, entryId, reason, payload = {}) => {
    const key = `${action}\u0000${entryId ?? ''}\u0000${reason ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({ action, entryId: entryId ?? null, reason: reason ?? null, payload });
  };

  for (const entry of entries) {
    if (entry.expired) {
      if (entry.status === 'expired') add('delete', entry.id, 'expired_status_entry_retained');
      else add('expire', entry.id, 'entry_expired');
      continue;
    }
    if (entry.supersededBy.length > 0) {
      add('expire', entry.id, 'superseded_by_active_entry', { supersededBy: entry.supersededBy });
    }
    if (entry.outdated) {
      add('review', entry.id, 'review_overdue', {
        reviewedAt: assessedAt,
        reviewIntervalDays: entry.reviewIntervalDays,
      });
    } else if (entry.stale) {
      add('review', entry.id, 'memory_stale', {
        reviewedAt: assessedAt,
        reviewIntervalDays: entry.reviewIntervalDays,
      });
    }
    if (entry.missingTrust) add('review', entry.id, 'missing_trust');
    else if (entry.lowTrust) add('review', entry.id, 'low_trust');
    if (entry.sourceState !== 'available') {
      add('edit', entry.id, MISSING_EVIDENCE_REASON[entry.sourceState] ?? 'missing_source', { suggestedFields: ['source'] });
    }
    if (!entry.topic) add('edit', entry.id, 'missing_topic', { suggestedFields: ['topic'] });

    const dateRecord = dateIssues.get(`entry:${entry.id}`);
    if (dateRecord) {
      const invalidFields = sortStrings([...dateRecord.fields].filter((field) => (
        field === 'updatedAt' || field === 'reviewedAt' || field === 'reviewAt' || field === 'expiresAt'
      )));
      if (dateRecord.reasons.has('missing_review_basis') || dateRecord.reasons.has('missing_review_history')) {
        add('review', entry.id, 'review_date_unknown', {
          reviewedAt: assessedAt,
          reviewIntervalDays: entry.reviewIntervalDays,
        });
      }
      if (dateRecord.reasons.has('invalid_date')) {
        add('edit', entry.id, 'invalid_date_metadata', { suggestedFields: invalidFields });
      }
    }
  }

  for (const id of overriddenIds) {
    const entry = entries.find((candidate) => candidate.id === id);
    add('review', id, 'overridden_by_current_requirement', { requirementId: entry?.overriddenBy ?? null });
  }
  for (const id of memoryConflictIds) add('review', id, 'contradictory_topic');
  for (const id of conflictingWithRequirementIds) {
    if (!overriddenIds.has(id) && !memoryConflictIds.has(id)) add('review', id, 'contradictory_topic');
  }
  if (requirementConflictRequirementIds.size > 0) {
    add('review', null, 'current_requirement_conflict', {
      requirementIds: sortStrings(requirementConflictRequirementIds),
    });
  }

  for (const group of duplicates.exact) {
    for (const id of group.duplicateIds) add('delete', id, 'exact_duplicate', { duplicateOf: group.keepId });
  }
  for (const group of duplicates.near) {
    for (const id of group.candidateIds) add('review', id, 'near_duplicate_topic', { compareWith: group.keepId });
  }

  for (const item of excluded) {
    if (item.reason === 'revoked') add('delete', item.id, 'revoked_entry_retained');
  }

  if (retrievedScopeSummary.ineligibleEntryIds.length > 0) {
    add('rebuild_index', null, 'retrieval_contains_ineligible_entries', {
      entryIds: retrievedScopeSummary.ineligibleEntryIds,
    });
  }

  specs.sort((a, b) => (
    compareStrings(a.entryId ?? '', b.entryId ?? '') ||
    compareStrings(a.action, b.action) ||
    compareStrings(a.reason ?? '', b.reason ?? '')
  ));

  return specs.map((spec, index) => ({
    schema: CONTEXT_QUALITY_CORRECTION_SCHEMA,
    correctionId: `corr-${String(index + 1).padStart(6, '0')}`,
    action: spec.action,
    entryId: spec.entryId,
    reason: spec.reason,
    payload: spec.payload,
    requiresOwnerAction: true,
    autoApply: false,
    applied: false,
  }));
}

function buildAudit({ assessedAt, rawEntries, entries, excluded, corrections }) {
  const audit = [{
    seq: 1,
    action: 'assess_context_quality',
    at: assessedAt,
    entriesRead: rawEntries.length,
    entriesAssessed: entries.length,
    entriesExcluded: excluded.length,
    correctionsRecommended: corrections.length,
    autoApply: false,
  }];
  let seq = 1;
  for (const item of [...excluded].sort((a, b) => compareStrings(a.id, b.id))) {
    seq += 1;
    audit.push({ seq, action: 'exclude_entry', entryId: item.id, reason: item.reason });
  }
  for (const correction of corrections) {
    seq += 1;
    audit.push({
      seq,
      action: 'recommend_correction',
      entryId: correction.entryId,
      recommendation: correction.action,
      reason: correction.reason,
    });
  }
  return audit;
}

/**
 * Build a pure owner correction descriptor. It never applies anything and
 * never mutates its input. Supports: edit (metadata patch), review / review
 * date, set_trust, pin, unpin, revoke, expire, delete and rebuild_index.
 */
export function ownerCorrectionDescriptor(input) {
  const code = 'contextQuality/invalid-correction';
  if (!isPlainObject(input)) fail(code, 'correction input must be an object');
  const allowedInput = new Set([
    'action', 'entryId', 'patch', 'reviewedAt', 'reviewIntervalDays',
    'trust', 'scope', 'reason', 'at', 'actor',
  ]);
  for (const key of Object.keys(input)) {
    if (!allowedInput.has(key)) fail(code, `unsupported correction field: ${key}`);
  }
  const action = input.action;
  if (typeof action !== 'string' || !CONTEXT_QUALITY_ACTIONS.includes(action)) {
    fail(code, `action must be one of ${CONTEXT_QUALITY_ACTIONS.join(', ')}`);
  }
  const needsEntryId = action !== 'rebuild_index';
  let entryId = null;
  if (needsEntryId) entryId = requireNonEmptyString(input.entryId, code, 'entryId');
  else if (input.entryId !== undefined && input.entryId !== null) fail(code, 'rebuild_index does not accept an entryId');

  const reason = input.reason === undefined || input.reason === null
    ? null
    : requireNonEmptyString(input.reason, code, 'reason');
  const payload = {};

  if (action === 'edit') {
    if (!isPlainObject(input.patch)) fail(code, 'edit requires a patch object');
    const patch = {};
    const keys = Object.keys(input.patch);
    if (keys.length === 0) fail(code, 'edit patch must not be empty');
    for (const key of keys.sort(compareStrings)) {
      if (!CONTEXT_QUALITY_EDITABLE_FIELDS.includes(key)) fail(code, `edit patch field is not allowed: ${key}`);
      const value = input.patch[key];
      if (key === 'topic') {
        if (value !== null && typeof value !== 'string') fail(code, 'patch.topic must be a string or null');
        patch.topic = typeof value === 'string' ? value.trim() : null;
      } else if (key === 'source') {
        if (value !== null && typeof value !== 'string' && !isPlainObject(value)) fail(code, 'patch.source must be a string, object or null');
        patch.source = deepCloneJson(value, 'patch.source');
      } else if (key === 'reviewIntervalDays') {
        patch.reviewIntervalDays = normalizeReviewInterval(value, undefined, code, 'patch.reviewIntervalDays');
        if (patch.reviewIntervalDays === undefined) fail(code, 'patch.reviewIntervalDays is required for the edit');
      } else if (key === 'contentHash') {
        if (value !== null && typeof value !== 'string') fail(code, 'patch.contentHash must be a string or null');
        patch.contentHash = typeof value === 'string' ? value.trim() : null;
      } else {
        const parsed = isoFromDateTime(value);
        if (parsed.invalid || (value !== null && parsed.ms === null)) fail(code, `patch.${key} must be a valid date or null`);
        patch[key] = isoOrNull(parsed.ms);
      }
    }
    payload.patch = patch;
  } else if (action === 'review') {
    if (input.reviewedAt !== undefined) {
      const parsed = isoFromDateTime(input.reviewedAt);
      if (parsed.invalid || parsed.ms === null) fail(code, 'reviewedAt must be a valid date');
      payload.reviewedAt = isoOrNull(parsed.ms);
    }
    if (input.reviewIntervalDays !== undefined) {
      if (!Number.isInteger(input.reviewIntervalDays) || input.reviewIntervalDays < MIN_REVIEW_DAYS || input.reviewIntervalDays > MAX_REVIEW_DAYS) {
        fail(code, `reviewIntervalDays must be an integer between ${MIN_REVIEW_DAYS} and ${MAX_REVIEW_DAYS}`);
      }
      payload.reviewIntervalDays = input.reviewIntervalDays;
    }
  } else if (action === 'set_trust') {
    if (typeof input.trust !== 'string' || !CONTEXT_QUALITY_TRUST_LEVELS.includes(input.trust)) {
      fail(code, `trust must be one of ${CONTEXT_QUALITY_TRUST_LEVELS.join(', ')}`);
    }
    payload.trust = input.trust;
  } else if (action === 'pin' || action === 'unpin') {
    payload.pinned = action === 'pin';
  } else if (action === 'rebuild_index') {
    if (input.scope !== undefined && input.scope !== null) payload.scope = normalizeScope(input.scope, 'correction scope');
  }

  const out = {
    schema: CONTEXT_QUALITY_CORRECTION_SCHEMA,
    action,
    entryId,
    reason,
    payload,
    requiresOwnerAction: true,
    autoApply: false,
    applied: false,
  };
  if (input.at !== undefined) {
    const parsed = isoFromDateTime(input.at);
    if (parsed.invalid || parsed.ms === null) fail(code, 'at must be a valid date');
    out.requestedAt = isoOrNull(parsed.ms);
  }
  if (input.actor !== undefined) out.actor = requireNonEmptyString(input.actor, code, 'actor');
  return deepFreeze(out);
}

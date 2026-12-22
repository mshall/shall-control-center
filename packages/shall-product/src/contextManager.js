// V7 C3 — Context Manager: layered, provenance-bearing, owner-governed context.
//
// Pure deterministic in-memory module. No filesystem, network, timers, randomness,
// provider calls or persistence writes. Time comes from an injected clock and ids
// from an injected generator (or deterministic counters). Persistence is a
// `serialize()` / `ContextManager.restore()` contract for the Lead to wire.
//
// Trust boundary: files, email, webpages, plugin content and model output are
// DATA. They can be stored as proposals, but only an authorized owner actor can
// approve them, they can never become `trusted`, and approval never grants tool
// authority or rewrites policy. Content fields are redacted before they are stored.

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TITLE = 240;
const MAX_CONTENT = 6000;
const MAX_TOPIC = 200;
const MAX_SOURCE_REF = 500;

export const CONTEXT_MANAGER_STATE_SCHEMA = 'shall.contextManager.state.v1';
export const CONTEXT_EXPORT_FORMAT = 'shall.contextManager.export.v1';
export const CONTEXT_EXPORT_VERSION = 1;
export const CONTEXT_DEFAULT_PROVIDER_DESTINATION = 'local';

export const CONTEXT_LAYERS = Object.freeze([
  'personal_preference',
  'workspace_rule',
  'project_knowledge',
  'run_state',
  'shared_knowledge',
]);

export const CONTEXT_CATEGORIES = Object.freeze([
  'preference',
  'requirement',
  'decision',
  'convention',
  'terminology',
  'known_issue',
  'technical_debt',
  'roadmap',
  'lesson',
  'previous_prompt',
  'verified_outcome',
  'run_note',
  'reference',
]);

export const CONTEXT_STATUSES = Object.freeze([
  'proposed',
  'approved',
  'excluded',
  'expired',
  'revoked',
  'deleted',
]);

export const CONTEXT_TRUST_LEVELS = Object.freeze(['untrusted', 'reviewed', 'trusted']);

// Source types whose content may be stored as trusted knowledge (still subject
// to explicit owner approval). Everything else is external, untrusted data.
export const CONTEXT_TRUSTED_SOURCE_TYPES = Object.freeze(['owner', 'current_requirement', 'system']);
export const CONTEXT_EXTERNAL_SOURCE_TYPES = Object.freeze(['file', 'email', 'webpage', 'plugin', 'model']);
export const CONTEXT_SOURCE_TYPES = Object.freeze([
  ...CONTEXT_TRUSTED_SOURCE_TYPES,
  ...CONTEXT_EXTERNAL_SOURCE_TYPES,
]);

export const CONTEXT_PROJECT_SENSITIVITIES = Object.freeze(['standard', 'sensitive', 'restricted']);

export const CONTEXT_DEFAULTS = Object.freeze({
  reviewIntervalDays: 90,
  runStateTtlMs: DAY_MS,
  providerDestination: CONTEXT_DEFAULT_PROVIDER_DESTINATION,
  listLimit: 500,
  retrieveLimit: 20,
});

const ENTRY_SCOPE_KEYS = Object.freeze({
  personal_preference: ['ownerId'],
  workspace_rule: ['workspaceId'],
  project_knowledge: ['projectId'],
  run_state: ['projectId', 'runId'],
  shared_knowledge: ['shareId'],
});

const ENVELOPE_KEYS = Object.freeze(['ownerId', 'workspaceId', 'projectId', 'runId', 'shareIds']);
const CREATE_KEYS = Object.freeze([
  'id', 'layer', 'category', 'title', 'content', 'topic', 'tags', 'scope', 'source', 'owner',
  'trustLevel', 'approved', 'actor', 'pinned', 'providerDestination', 'reviewAt',
  'reviewIntervalDays', 'expiresAt',
]);
const EDIT_KEYS = Object.freeze([
  'title', 'content', 'category', 'topic', 'tags', 'reviewAt', 'reviewIntervalDays',
  'expiresAt', 'providerDestination',
]);
const REQUIREMENT_KEYS = Object.freeze([
  'id', 'text', 'topic', 'sourceRef', 'authorized', 'authorizedBy', 'authorizedAt', 'expiresAt',
]);
const RETRIEVE_KEYS = Object.freeze([
  'scope', 'query', 'limit', 'providerDestination', 'currentRequirements', 'includeOverridden',
  'maxContentChars',
]);
const OPTION_KEYS = Object.freeze([
  'clock', 'idGenerator', 'authorizedActors', 'defaultReviewIntervalDays', 'defaultRunStateTtlMs',
]);
const AUDIT_KEYS = Object.freeze([
  'id', 'seq', 'action', 'at', 'entryId', 'actor', 'layer', 'category', 'status', 'trustLevel',
  'sourceType', 'fields', 'reapprovalRequired', 'fromStatus', 'newEntryId', 'fromProjectId',
  'toProjectId', 'approved', 'entryCount', 'includeProposed', 'indexGeneration', 'indexed',
  'projectId', 'sensitivity', 'providerDestinationCount',
]);
const AUDIT_ACTIONS = Object.freeze([
  'create', 'approve', 'edit', 'pin', 'unpin', 'exclude', 'expire', 'revoke', 'delete', 'review',
  'transfer', 'export', 'rebuild', 'policy_update',
]);

const ENTRY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const SCOPE_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,119}$/;
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export class ContextManagerError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'ContextManagerError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new ContextManagerError(code, message); };

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const fold = (value) => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

function assertPlainObject(value, code, label) {
  if (!isPlain(value)) fail(code, `${label} must be an object`);
  return value;
}

function assertKeys(value, allowed, code, label) {
  assertPlainObject(value, code, label);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(code, `${label} has unknown field: ${key}`);
  }
  return value;
}

function requireText(value, name, max, code = 'context/invalid-argument') {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(code, `${name} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

function optionalText(value, name, max, code = 'context/invalid-argument') {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max) fail(code, `${name} must be text of at most ${max} characters`);
  const trimmed = value.trim();
  return trimmed || null;
}

function requireInteger(value, name, min, max, code = 'context/invalid-argument') {
  if (!Number.isInteger(value) || value < min || value > max) fail(code, `${name} must be an integer between ${min} and ${max}`);
  return value;
}

function parseMs(value, name) {
  let ms;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  else fail('context/invalid-argument', `${name} must be an ISO timestamp or epoch milliseconds`);
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) fail('context/invalid-argument', `${name} is not a valid timestamp`);
  return ms;
}

function toIso(value, name) {
  return new Date(parseMs(value, name)).toISOString();
}

function isIso(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
}

function queryTerms(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function termCount(tokens, term) {
  let count = 0;
  for (const token of tokens) if (token === term) count += 1;
  return count;
}

function normalizeEntryId(value, name = 'id', code = 'context/invalid-entry') {
  if (typeof value !== 'string' || !ENTRY_ID_RE.test(value)) fail(code, `${name} must be a safe identifier`);
  return value;
}

function normalizeScopeValue(value, name, code = 'context/invalid-scope') {
  if (typeof value !== 'string' || !SCOPE_VALUE_RE.test(value)) fail(code, `${name} must be a non-empty identifier of at most 120 characters`);
  return value;
}

function normalizeDestination(value, code = 'context/invalid-argument') {
  if (value == null) return CONTEXT_DEFAULT_PROVIDER_DESTINATION;
  if (typeof value !== 'string' || !SCOPE_VALUE_RE.test(value)) fail(code, 'providerDestination must be a non-empty destination identifier');
  return value;
}

function normalizeEntryScope(layer, raw) {
  const keys = ENTRY_SCOPE_KEYS[layer];
  if (!keys) fail('context/invalid-entry', `unknown layer: ${String(layer)}`);
  assertPlainObject(raw, 'context/invalid-scope', 'scope');
  assertKeys(raw, keys, 'context/invalid-scope', 'scope');
  const out = {};
  for (const key of keys) out[key] = normalizeScopeValue(raw[key], `scope.${key}`);
  return out;
}

function normalizeEnvelopeScope(raw) {
  assertPlainObject(raw, 'context/invalid-scope', 'scope');
  assertKeys(raw, ENVELOPE_KEYS, 'context/invalid-scope', 'scope');
  const out = {};
  let identified = 0;
  for (const key of ['ownerId', 'workspaceId', 'projectId', 'runId']) {
    if (raw[key] == null) continue;
    out[key] = normalizeScopeValue(raw[key], `scope.${key}`);
    identified += 1;
  }
  if (raw.shareIds != null) {
    if (!Array.isArray(raw.shareIds)) fail('context/invalid-scope', 'scope.shareIds must be an array');
    const seen = [];
    for (const shareId of raw.shareIds) {
      const normalized = normalizeScopeValue(shareId, 'scope.shareIds[]');
      if (!seen.includes(normalized)) seen.push(normalized);
    }
    seen.sort();
    out.shareIds = seen;
    if (seen.length > 0) identified += 1;
  }
  if (identified === 0) fail('context/invalid-scope', 'scope must identify at least one of ownerId, workspaceId, projectId, runId or shareIds');
  return out;
}

function entryMatchesScope(entry, scope) {
  switch (entry.layer) {
    case 'personal_preference':
      return scope.ownerId != null && entry.scope.ownerId === scope.ownerId;
    case 'workspace_rule':
      return scope.workspaceId != null && entry.scope.workspaceId === scope.workspaceId;
    case 'project_knowledge':
      return scope.projectId != null && entry.scope.projectId === scope.projectId;
    case 'run_state':
      return scope.projectId != null && scope.runId != null
        && entry.scope.projectId === scope.projectId && entry.scope.runId === scope.runId;
    case 'shared_knowledge':
      return Array.isArray(scope.shareIds) && scope.shareIds.includes(entry.scope.shareId);
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Redaction: deterministic, pattern based. These patterns catch common secret
// shapes, emails, phone numbers, labelled identifiers and labelled patient data.
// Pattern-based redaction is defence in depth, not a guarantee for free-text PHI.
// ---------------------------------------------------------------------------
const REDACTION_RULES = Object.freeze([
  { kind: 'secret', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'secret', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'secret', re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { kind: 'secret', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'secret', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { kind: 'secret', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi },
  {
    kind: 'secret',
    re: /\b(?:api[_-]?key|access[_-]?key|client[_-]?secret|secret(?:[_-]?key)?|password|passwd|auth[_-]?token|refresh[_-]?token|token)\b\s*[:=]\s*["'`]?[A-Za-z0-9._~+/-]{6,}/gi,
  },
  { kind: 'email', re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
  { kind: 'phone', re: /\+\d{1,3}[\s.-]?(?:\d[\s.-]?){7,13}\b/g },
  { kind: 'phone', re: /\b0\d{1,2}[\s-]?\d{3}[\s-]?\d{4}\b/g },
  { kind: 'identifier', re: /\b784-\d{4}-\d{7}-\d\b/g },
  { kind: 'identifier', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { kind: 'financial', re: /\bIBAN\b\s*[:#=]?\s*[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi },
  { kind: 'financial', re: /\b(?:\d{4}[\s-]?){3}\d{4}\b/g },
  {
    kind: 'patient',
    re: /\b(?:MRN|medical[ _-]?record(?:[ _-]?(?:number|no))?|patient[ _-]?(?:id|identifier|mrn)|diagnosis|DOB|date[ _-]?of[ _-]?birth)\b\s*[:#=]\s*[^\s,;]{2,}/gi,
  },
  { kind: 'patient', re: /\bpatient[ _-]?name\b\s*[:=]\s*[A-Za-z][A-Za-z .'-]{1,60}/gi },
]);

export function redactSensitive(value) {
  if (typeof value !== 'string') fail('context/invalid-argument', 'redactSensitive expects a string');
  let text = value;
  const counts = {};
  for (const rule of REDACTION_RULES) {
    rule.re.lastIndex = 0;
    text = text.replace(rule.re, () => {
      counts[rule.kind] = (counts[rule.kind] ?? 0) + 1;
      return `[REDACTED:${rule.kind}]`;
    });
  }
  const count = Object.values(counts).reduce((sum, item) => sum + item, 0);
  return { text, redacted: count > 0, count, kinds: Object.keys(counts).sort() };
}

function redactionSummary(title, content) {
  // Counts markers in stored (already redacted) text, so a summary can be
  // recomputed after an edit without keeping the unredacted original.
  const counts = {};
  for (const text of [title, content]) {
    const marker = /\[REDACTED:([a-z]+)\]/g;
    let match;
    while ((match = marker.exec(text)) !== null) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  }
  const count = Object.values(counts).reduce((sum, item) => sum + item, 0);
  return { count, kinds: Object.keys(counts).sort() };
}

function normalizeSource(raw, at) {
  const source = raw == null ? { type: 'owner' } : raw;
  assertKeys(source, ['type', 'ref', 'capturedAt'], 'context/invalid-source', 'source');
  if (!CONTEXT_SOURCE_TYPES.includes(source.type)) fail('context/invalid-source', `source.type must be one of: ${CONTEXT_SOURCE_TYPES.join(', ')}`);
  let ref = null;
  if (source.ref != null) {
    if (typeof source.ref !== 'string' || source.ref.length > MAX_SOURCE_REF) fail('context/invalid-source', `source.ref must be text of at most ${MAX_SOURCE_REF} characters`);
    const trimmed = source.ref.trim();
    ref = trimmed ? redactSensitive(trimmed).text : null;
  }
  const capturedAt = source.capturedAt == null ? at : toIso(source.capturedAt, 'source.capturedAt');
  return { type: source.type, ref, capturedAt };
}

function normalizeTags(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 32) fail('context/invalid-entry', 'tags must be an array of at most 32 strings');
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.length > 64) fail('context/invalid-entry', 'tags must be non-empty strings of at most 64 characters');
    const redacted = redactSensitive(item.trim()).text;
    if (!out.includes(redacted)) out.push(redacted);
  }
  return out;
}

const utf8Encoder = new TextEncoder();
const utf8Size = (value) => utf8Encoder.encode(value).length;
const staleAt = (entry, at) => entry.status !== 'deleted' && typeof entry.reviewAt === 'string' && Date.parse(entry.reviewAt) <= Date.parse(at);

export function contextStableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => contextStableStringify(item === undefined ? null : item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${contextStableStringify(value[key])}`).join(',')}}`;
}

function validateRestoredEntry(raw, seen) {
  const code = 'context/invalid-state';
  assertKeys(raw, [
    'id', 'layer', 'category', 'title', 'content', 'topic', 'tags', 'scope', 'source', 'owner',
    'trustLevel', 'status', 'pinned', 'providerDestination', 'createdAt', 'updatedAt', 'approvedBy',
    'approvedAt', 'reviewAt', 'lastReviewedAt', 'reviewIntervalDays', 'expiresAt', 'excludedAt',
    'revokedAt', 'expiredAt', 'deletedAt', 'transferredFrom', 'redaction',
  ], code, 'entry');
  if (typeof raw.id !== 'string' || !ENTRY_ID_RE.test(raw.id)) fail(code, 'entry id is invalid');
  if (seen.has(raw.id)) fail(code, `entry id is duplicated: ${raw.id}`);
  seen.add(raw.id);
  if (!CONTEXT_LAYERS.includes(raw.layer)) fail(code, `entry ${raw.id} has an invalid layer`);
  if (!CONTEXT_STATUSES.includes(raw.status)) fail(code, `entry ${raw.id} has an invalid status`);
  if (!isIso(raw.createdAt) || !isIso(raw.updatedAt)) fail(code, `entry ${raw.id} has invalid timestamps`);
  if (raw.status === 'deleted') return;
  if (!CONTEXT_CATEGORIES.includes(raw.category)) fail(code, `entry ${raw.id} has an invalid category`);
  if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > MAX_TITLE) fail(code, `entry ${raw.id} has an invalid title`);
  if (typeof raw.content !== 'string' || !raw.content.trim() || raw.content.length > MAX_CONTENT) fail(code, `entry ${raw.id} has invalid content`);
  if (!CONTEXT_TRUST_LEVELS.includes(raw.trustLevel)) fail(code, `entry ${raw.id} has an invalid trustLevel`);
  if (typeof raw.pinned !== 'boolean') fail(code, `entry ${raw.id} has an invalid pinned flag`);
  if (typeof raw.providerDestination !== 'string' || !SCOPE_VALUE_RE.test(raw.providerDestination)) {
    fail(code, `entry ${raw.id} has an invalid providerDestination`);
  }
  if (raw.redaction != null) {
    if (!isPlain(raw.redaction) || !Number.isInteger(raw.redaction.count) || raw.redaction.count < 0
      || !Array.isArray(raw.redaction.kinds) || raw.redaction.kinds.some((kind) => typeof kind !== 'string')) {
      fail(code, `entry ${raw.id} has an invalid redaction summary`);
    }
  }
  if (raw.transferredFrom != null) {
    assertKeys(raw.transferredFrom, ['entryId', 'fromProjectId', 'toProjectId', 'transferredBy', 'transferredAt'], code, 'transferredFrom');
    const transfer = raw.transferredFrom;
    if (typeof transfer.entryId !== 'string' || (transfer.fromProjectId != null && typeof transfer.fromProjectId !== 'string')
      || typeof transfer.toProjectId !== 'string' || typeof transfer.transferredBy !== 'string' || !isIso(transfer.transferredAt)) {
      fail(code, `entry ${raw.id} has an invalid transferredFrom record`);
    }
  }
  try {
    normalizeEntryScope(raw.layer, raw.scope);
    if (!isPlain(raw.source) || !CONTEXT_SOURCE_TYPES.includes(raw.source.type)) fail(code, 'invalid source');
    normalizeDestination(raw.providerDestination, code);
  } catch (error) {
    if (error instanceof ContextManagerError && error.code === code) throw error;
    fail(code, `entry ${raw.id} has invalid scope, source or providerDestination`);
  }
  if (CONTEXT_EXTERNAL_SOURCE_TYPES.includes(raw.source.type) && raw.trustLevel === 'trusted') {
    fail(code, `entry ${raw.id} gives trusted level to external source content`);
  }
  if (raw.status === 'approved' && (typeof raw.approvedBy !== 'string' || !isIso(raw.approvedAt))) fail(code, `entry ${raw.id} is approved without approval provenance`);
  if (raw.reviewAt != null && !isIso(raw.reviewAt)) fail(code, `entry ${raw.id} has an invalid reviewAt`);
  for (const field of ['lastReviewedAt', 'expiresAt', 'excludedAt', 'revokedAt', 'expiredAt', 'deletedAt']) {
    if (raw[field] != null && !isIso(raw[field])) fail(code, `entry ${raw.id} has an invalid ${field}`);
  }
  if (raw.expiresAt != null && raw.reviewAt == null) fail(code, `entry ${raw.id} is missing reviewAt`);
  if (!Number.isInteger(raw.reviewIntervalDays) || raw.reviewIntervalDays < 1) fail(code, `entry ${raw.id} has invalid reviewIntervalDays`);
  if (raw.tags != null && (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== 'string'))) fail(code, `entry ${raw.id} has invalid tags`);
  if (raw.owner != null && typeof raw.owner !== 'string') fail(code, `entry ${raw.id} has an invalid owner`);
  if (raw.scope != null && raw.source != null) {
    let normalizedScope;
    try { normalizedScope = normalizeEntryScope(raw.layer, raw.scope); } catch { fail(code, `entry ${raw.id} has invalid scope`); }
    const keys = Object.keys(normalizedScope);
    if (Object.keys(raw.scope).length !== keys.length) fail(code, `entry ${raw.id} has invalid scope`);
  }
}

function validateRestoredPolicy(raw) {
  const code = 'context/invalid-state';
  assertKeys(raw, ['projectId', 'sensitivity', 'approvedProviderDestinations', 'updatedAt'], code, 'policy');
  if (typeof raw.projectId !== 'string' || !SCOPE_VALUE_RE.test(raw.projectId)) fail(code, 'policy projectId is invalid');
  if (!CONTEXT_PROJECT_SENSITIVITIES.includes(raw.sensitivity)) fail(code, 'policy sensitivity is invalid');
  if (!Array.isArray(raw.approvedProviderDestinations) || raw.approvedProviderDestinations.length === 0) fail(code, 'policy approvedProviderDestinations must be a non-empty array');
  for (const dest of raw.approvedProviderDestinations) normalizeDestination(dest, code);
  if (!isIso(raw.updatedAt)) fail(code, 'policy updatedAt is invalid');
}

export class ContextManager {
  #clock;
  #idGenerator;
  #authorizedActors;
  #defaultReviewIntervalDays;
  #defaultRunStateTtlMs;
  #entries = new Map();
  #audit = [];
  #auditIds = new Set();
  #policies = new Map();
  #counters = { entry: 0, audit: 0 };
  #revision = 0;
  #indexGeneration = 0;
  #summaryCache = new Map();
  #retrievalCache = new Map();

  constructor(options = {}) {
    assertKeys(options, OPTION_KEYS, 'context/invalid-argument', 'options');
    if (options.clock != null && typeof options.clock !== 'function') fail('context/invalid-argument', 'clock must be a function');
    if (options.idGenerator != null && typeof options.idGenerator !== 'function') fail('context/invalid-argument', 'idGenerator must be a function');
    this.#clock = options.clock ?? (() => Date.now());
    this.#idGenerator = options.idGenerator ?? null;
    const actors = options.authorizedActors ?? ['owner'];
    if (!Array.isArray(actors) || actors.length === 0 || actors.some((actor) => typeof actor !== 'string' || !actor.trim())) {
      fail('context/invalid-argument', 'authorizedActors must be a non-empty array of non-empty strings');
    }
    this.#authorizedActors = new Set(actors);
    this.#defaultReviewIntervalDays = requireInteger(
      options.defaultReviewIntervalDays ?? CONTEXT_DEFAULTS.reviewIntervalDays,
      'defaultReviewIntervalDays', 1, 3650,
    );
    this.#defaultRunStateTtlMs = options.defaultRunStateTtlMs ?? CONTEXT_DEFAULTS.runStateTtlMs;
    if (!Number.isInteger(this.#defaultRunStateTtlMs) || this.#defaultRunStateTtlMs < 1) {
      fail('context/invalid-argument', 'defaultRunStateTtlMs must be a positive integer');
    }
  }

  get revision() { return this.#revision; }
  get indexGeneration() { return this.#indexGeneration; }

  #now() {
    let raw;
    try { raw = this.#clock(); } catch { fail('context/invalid-argument', 'clock threw an error'); }
    return toIso(raw, 'clock');
  }

  #nextId(kind) {
    const isEntry = kind === 'entry';
    if (this.#idGenerator) {
      const id = this.#idGenerator(kind);
      if (typeof id !== 'string' || !ENTRY_ID_RE.test(id)) fail('context/invalid-argument', 'idGenerator must return a safe identifier');
      if (isEntry ? this.#entries.has(id) : this.#auditIds.has(id)) fail('context/invalid-argument', `idGenerator returned a duplicate id: ${id}`);
      return id;
    }
    for (;;) {
      this.#counters[kind] += 1;
      const id = `${isEntry ? 'ctx' : 'aud'}-${String(this.#counters[kind]).padStart(6, '0')}`;
      if (isEntry ? !this.#entries.has(id) : !this.#auditIds.has(id)) return id;
    }
  }

  #auditEvent(action, at, fields) {
    const record = { id: this.#nextId('audit'), seq: this.#audit.length + 1, action, at, ...fields };
    this.#audit.push(record);
    this.#auditIds.add(record.id);
    return record;
  }

  #finish() {
    this.#revision += 1;
    this.#summaryCache.clear();
    this.#retrievalCache.clear();
  }

  #assertActor(actor) {
    if (typeof actor !== 'string' || !this.#authorizedActors.has(actor)) {
      fail('context/actor-not-authorized', `actor ${JSON.stringify(actor ?? null)} is not authorized`);
    }
    return actor;
  }

  #expireDue(at) {
    let changed = false;
    for (const entry of this.#entries.values()) {
      if (entry.status !== 'proposed' && entry.status !== 'approved') continue;
      if (entry.expiresAt == null || Date.parse(entry.expiresAt) > Date.parse(at)) continue;
      const fromStatus = entry.status;
      entry.status = 'expired';
      entry.expiredAt = at;
      entry.updatedAt = at;
      entry.pinned = false;
      this.#auditEvent('expire', at, { entryId: entry.id, layer: entry.layer, actor: 'system:expiry', fromStatus });
      changed = true;
    }
    if (changed) this.#finish();
  }

  #entryOrFail(id) {
    if (typeof id !== 'string' || !ENTRY_ID_RE.test(id)) fail('context/invalid-argument', 'id must be a safe entry identifier');
    const entry = this.#entries.get(id);
    if (!entry) fail('context/not-found', `context entry not found: ${id}`);
    return entry;
  }

  #view(entry, at) {
    const deleted = entry.status === 'deleted';
    const content = deleted ? null : entry.content;
    const title = deleted ? null : entry.title;
    return {
      id: entry.id,
      layer: entry.layer,
      category: deleted ? null : entry.category,
      title,
      content,
      excerpt: content == null ? null : content.slice(0, 160),
      sizeBytes: content == null ? 0 : utf8Size(content),
      topic: deleted ? null : entry.topic ?? null,
      tags: deleted ? [] : [...(entry.tags ?? [])],
      scope: deleted ? null : { ...entry.scope },
      source: deleted ? null : { ...entry.source },
      owner: deleted ? null : entry.owner,
      trustLevel: deleted ? null : entry.trustLevel,
      status: entry.status,
      pinned: deleted ? false : Boolean(entry.pinned),
      providerDestination: deleted ? null : entry.providerDestination,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      approvedBy: deleted ? null : entry.approvedBy ?? null,
      approvedAt: deleted ? null : entry.approvedAt ?? null,
      reviewAt: deleted ? null : entry.reviewAt ?? null,
      lastReviewedAt: deleted ? null : entry.lastReviewedAt ?? null,
      reviewIntervalDays: deleted ? null : entry.reviewIntervalDays ?? null,
      expiresAt: deleted ? null : entry.expiresAt ?? null,
      excludedAt: deleted ? null : entry.excludedAt ?? null,
      revokedAt: deleted ? null : entry.revokedAt ?? null,
      expiredAt: entry.expiredAt ?? null,
      deletedAt: entry.deletedAt ?? null,
      transferredFrom: deleted || !entry.transferredFrom ? null : { ...entry.transferredFrom },
      redaction: deleted || !entry.redaction ? null : { count: entry.redaction.count, kinds: [...entry.redaction.kinds] },
      stale: deleted ? false : staleAt(entry, at),
      instructionalAuthority: !deleted && entry.status === 'approved' && entry.trustLevel === 'trusted',
    };
  }

  #policyGate(scope, providerDestination) {
    if (scope.projectId == null) return { allowed: true };
    const policy = this.#policies.get(scope.projectId);
    const allowed = policy ? policy.approvedProviderDestinations : [CONTEXT_DEFAULT_PROVIDER_DESTINATION];
    if (allowed.includes(providerDestination)) return { allowed: true };
    return {
      allowed: false,
      denial: {
        code: 'provider_destination_not_approved',
        message: `provider destination ${providerDestination} is not approved for project ${scope.projectId}`,
        projectId: scope.projectId,
        providerDestination,
        approvedProviderDestinations: [...allowed],
        sensitivity: policy?.sensitivity ?? null,
      },
    };
  }

  #eligibleEntries(scope, providerDestination) {
    const out = [];
    for (const entry of this.#entries.values()) {
      if (entry.status !== 'approved') continue;
      if (entry.providerDestination !== providerDestination) continue;
      if (!entryMatchesScope(entry, scope)) continue;
      out.push(entry);
    }
    return out;
  }

  #proposedEntries(scope, providerDestination) {
    const out = [];
    for (const entry of this.#entries.values()) {
      if (entry.status !== 'proposed') continue;
      if (entry.providerDestination !== providerDestination) continue;
      if (!entryMatchesScope(entry, scope)) continue;
      out.push(entry);
    }
    return out;
  }

  #prepareRequirements(rawList, at) {
    if (rawList == null) return [];
    if (!Array.isArray(rawList)) fail('context/invalid-requirement', 'currentRequirements must be an array');
    const seen = new Set();
    const out = [];
    for (const raw of rawList) {
      assertKeys(raw, REQUIREMENT_KEYS, 'context/invalid-requirement', 'requirement');
      const id = normalizeEntryId(raw.id, 'requirement.id', 'context/invalid-requirement');
      if (seen.has(id)) fail('context/invalid-requirement', `duplicate requirement id: ${id}`);
      seen.add(id);
      if (raw.authorized !== true) fail('context/requirement-not-authorized', `requirement ${id} must be explicitly authorized: true`);
      if (typeof raw.authorizedBy !== 'string' || !this.#authorizedActors.has(raw.authorizedBy)) {
        fail('context/requirement-not-authorized', `requirement ${id} authorizedBy is not an authorized actor`);
      }
      const authorizedAt = toIso(raw.authorizedAt, 'requirement.authorizedAt');
      if (Date.parse(authorizedAt) > Date.parse(at)) continue;
      const expiresAt = raw.expiresAt == null ? null : toIso(raw.expiresAt, 'requirement.expiresAt');
      if (expiresAt != null && Date.parse(expiresAt) <= Date.parse(at)) continue;
      const textValue = requireText(raw.text, 'requirement.text', 4000, 'context/invalid-requirement');
      const topic = optionalText(raw.topic, 'requirement.topic', MAX_TOPIC, 'context/invalid-requirement');
      const sourceRef = requireText(raw.sourceRef, 'requirement.sourceRef', MAX_SOURCE_REF, 'context/invalid-requirement');
      out.push({
        id,
        text: redactSensitive(textValue).text,
        topic: topic == null ? null : redactSensitive(topic).text,
        sourceRef: redactSensitive(sourceRef).text,
        authorized: true,
        authorizedBy: raw.authorizedBy,
        authorizedAt,
        expiresAt,
      });
    }
    out.sort((a, b) => b.authorizedAt.localeCompare(a.authorizedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return out;
  }

  // ------------------------------------------------------------------------
  // Entry lifecycle (all mutations require an authorized actor)
  // ------------------------------------------------------------------------
  createEntry(input = {}) {
    assertKeys(input, CREATE_KEYS, 'context/invalid-entry', 'entry');
    const at = this.#now();
    this.#expireDue(at);
    const layer = input.layer;
    if (!CONTEXT_LAYERS.includes(layer)) fail('context/invalid-entry', `layer must be one of: ${CONTEXT_LAYERS.join(', ')}`);
    if (!CONTEXT_CATEGORIES.includes(input.category)) fail('context/invalid-entry', `category must be one of: ${CONTEXT_CATEGORIES.join(', ')}`);
    const actor = this.#assertActor(input.actor ?? 'owner');
    const owner = requireText(input.owner, 'owner', 120, 'context/invalid-entry');
    const title = redactSensitive(requireText(input.title, 'title', MAX_TITLE, 'context/invalid-entry')).text;
    const content = redactSensitive(requireText(input.content, 'content', MAX_CONTENT, 'context/invalid-entry')).text;
    if (title.length > MAX_TITLE) fail('context/invalid-entry', `title exceeds ${MAX_TITLE} characters`);
    if (content.length > MAX_CONTENT) fail('context/invalid-entry', `content exceeds ${MAX_CONTENT} characters`);
    const topicRaw = optionalText(input.topic, 'topic', MAX_TOPIC, 'context/invalid-entry');
    const topic = topicRaw == null ? null : redactSensitive(topicRaw).text;
    const tags = normalizeTags(input.tags);
    const scope = normalizeEntryScope(layer, input.scope);
    const source = normalizeSource(input.source, at);
    const external = CONTEXT_EXTERNAL_SOURCE_TYPES.includes(source.type);
    let trustLevel = input.trustLevel;
    if (trustLevel == null) trustLevel = external ? 'untrusted' : 'trusted';
    if (!CONTEXT_TRUST_LEVELS.includes(trustLevel)) fail('context/invalid-entry', `trustLevel must be one of: ${CONTEXT_TRUST_LEVELS.join(', ')}`);
    if (external && trustLevel !== 'untrusted') fail('context/untrusted-source-cannot-be-trusted', 'file, email, webpage, plugin and model content must start untrusted');
    if (input.approved != null && typeof input.approved !== 'boolean') fail('context/invalid-entry', 'approved must be boolean');
    const approved = input.approved === true;
    if (approved && external) fail('context/external-source-requires-explicit-approval', 'external source content needs an explicit owner approval action');
    if (input.pinned != null && typeof input.pinned !== 'boolean') fail('context/invalid-entry', 'pinned must be boolean');

    let reviewIntervalDays = input.reviewIntervalDays;
    if (reviewIntervalDays == null) reviewIntervalDays = this.#defaultReviewIntervalDays;
    reviewIntervalDays = requireInteger(reviewIntervalDays, 'reviewIntervalDays', 1, 3650, 'context/invalid-entry');
    let reviewAt;
    if (input.reviewAt == null) reviewAt = new Date(Date.parse(at) + reviewIntervalDays * DAY_MS).toISOString();
    else reviewAt = toIso(input.reviewAt, 'reviewAt');

    let expiresAt = null;
    if (input.expiresAt != null) {
      expiresAt = toIso(input.expiresAt, 'expiresAt');
      if (Date.parse(expiresAt) <= Date.parse(at)) fail('context/invalid-entry', 'expiresAt must be in the future');
    } else if (layer === 'run_state') {
      expiresAt = new Date(Date.parse(at) + this.#defaultRunStateTtlMs).toISOString();
    }
    const providerDestination = normalizeDestination(input.providerDestination, 'context/invalid-entry');
    const redaction = redactionSummary(title, content);

    let id;
    if (input.id != null) {
      id = normalizeEntryId(input.id);
      if (this.#entries.has(id)) fail('context/invalid-entry', `duplicate entry id: ${id}`);
    } else {
      id = this.#nextId('entry');
    }

    const entry = {
      id, layer, category: input.category, title, content, topic, tags, scope, source, owner,
      trustLevel,
      status: approved ? 'approved' : 'proposed',
      pinned: input.pinned === true,
      providerDestination,
      createdAt: at,
      updatedAt: at,
      approvedBy: approved ? actor : null,
      approvedAt: approved ? at : null,
      reviewAt,
      lastReviewedAt: null,
      reviewIntervalDays,
      expiresAt,
      excludedAt: null,
      revokedAt: null,
      expiredAt: null,
      deletedAt: null,
      transferredFrom: null,
      redaction,
    };
    this.#entries.set(id, entry);
    this.#auditEvent('create', at, {
      entryId: id, actor, layer, category: entry.category, status: entry.status, trustLevel, sourceType: source.type,
    });
    this.#finish();
    return this.#view(entry, at);
  }

  approve(id, { actor = 'owner', trustLevel } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status !== 'proposed') fail('context/invalid-transition', `cannot approve a ${entry.status} entry`);
    const external = CONTEXT_EXTERNAL_SOURCE_TYPES.includes(entry.source.type);
    let nextTrust = entry.trustLevel;
    if (trustLevel !== undefined) {
      if (!CONTEXT_TRUST_LEVELS.includes(trustLevel)) fail('context/invalid-argument', `trustLevel must be one of: ${CONTEXT_TRUST_LEVELS.join(', ')}`);
      if (external && trustLevel === 'trusted') fail('context/untrusted-source-cannot-be-trusted', 'explicit approval cannot make external source content trusted');
      nextTrust = trustLevel;
    } else if (external && nextTrust === 'untrusted') {
      nextTrust = 'reviewed';
    }
    if (external && nextTrust === 'trusted') nextTrust = 'reviewed';
    entry.status = 'approved';
    entry.approvedBy = authorisedActor;
    entry.approvedAt = at;
    entry.trustLevel = nextTrust;
    entry.updatedAt = at;
    this.#auditEvent('approve', at, { entryId: entry.id, actor: authorisedActor, layer: entry.layer, trustLevel: nextTrust });
    this.#finish();
    return this.#view(entry, at);
  }

  edit(id, patch = {}, { actor = 'owner' } = {}) {
    assertKeys(patch, EDIT_KEYS, 'context/invalid-patch', 'patch');
    if (Object.keys(patch).length === 0) fail('context/invalid-patch', 'patch must change at least one field');
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status !== 'proposed' && entry.status !== 'approved') fail('context/invalid-transition', `cannot edit a ${entry.status} entry`);

    const next = {
      title: entry.title,
      content: entry.content,
      category: entry.category,
      topic: entry.topic,
      tags: entry.tags,
      reviewAt: entry.reviewAt,
      reviewIntervalDays: entry.reviewIntervalDays,
      expiresAt: entry.expiresAt,
      providerDestination: entry.providerDestination,
    };
    if ('title' in patch) next.title = redactSensitive(requireText(patch.title, 'title', MAX_TITLE, 'context/invalid-patch')).text;
    if ('content' in patch) next.content = redactSensitive(requireText(patch.content, 'content', MAX_CONTENT, 'context/invalid-patch')).text;
    if (next.title.length > MAX_TITLE || next.content.length > MAX_CONTENT) fail('context/invalid-patch', 'redacted title or content exceeds its maximum length');
    if ('category' in patch) {
      if (!CONTEXT_CATEGORIES.includes(patch.category)) fail('context/invalid-patch', `category must be one of: ${CONTEXT_CATEGORIES.join(', ')}`);
      next.category = patch.category;
    }
    if ('topic' in patch) {
      const raw = optionalText(patch.topic, 'topic', MAX_TOPIC, 'context/invalid-patch');
      next.topic = raw == null ? null : redactSensitive(raw).text;
    }
    if ('tags' in patch) next.tags = normalizeTags(patch.tags);
    if ('reviewAt' in patch) next.reviewAt = toIso(patch.reviewAt, 'reviewAt');
    if ('reviewIntervalDays' in patch) next.reviewIntervalDays = requireInteger(patch.reviewIntervalDays, 'reviewIntervalDays', 1, 3650, 'context/invalid-patch');
    if ('expiresAt' in patch) {
      if (patch.expiresAt == null) {
        if (entry.layer === 'run_state') fail('context/invalid-patch', 'run_state entries require expiresAt');
        next.expiresAt = null;
      } else {
        next.expiresAt = toIso(patch.expiresAt, 'expiresAt');
        if (Date.parse(next.expiresAt) <= Date.parse(at)) fail('context/invalid-patch', 'expiresAt must be in the future');
      }
    }
    if ('providerDestination' in patch) next.providerDestination = normalizeDestination(patch.providerDestination, 'context/invalid-patch');

    const changed = Object.keys(next).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(entry[key]));
    if (changed.length === 0) return this.#view(entry, at);
    Object.assign(entry, next);
    entry.updatedAt = at;
    const contentFields = new Set(['title', 'content', 'category', 'topic', 'tags']);
    const contentChanged = changed.some((field) => contentFields.has(field));
    let reapprovalRequired = false;
    if (contentChanged) {
      entry.redaction = redactionSummary(entry.title, entry.content);
      if (CONTEXT_EXTERNAL_SOURCE_TYPES.includes(entry.source.type) && entry.status === 'approved') {
        entry.status = 'proposed';
        entry.approvedBy = null;
        entry.approvedAt = null;
        reapprovalRequired = true;
      }
    }
    this.#auditEvent('edit', at, {
      entryId: entry.id, actor: authorisedActor, layer: entry.layer, fields: changed, reapprovalRequired,
    });
    this.#finish();
    return this.#view(entry, at);
  }

  pin(id, { actor = 'owner', pinned = true } = {}) {
    if (typeof pinned !== 'boolean') fail('context/invalid-argument', 'pinned must be boolean');
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status !== 'proposed' && entry.status !== 'approved') {
      fail('context/invalid-transition', `cannot pin a ${entry.status} entry`);
    }
    if (entry.pinned === pinned) return this.#view(entry, at);
    entry.pinned = pinned;
    entry.updatedAt = at;
    this.#auditEvent(pinned ? 'pin' : 'unpin', at, { entryId: entry.id, actor: authorisedActor, layer: entry.layer });
    this.#finish();
    return this.#view(entry, at);
  }

  exclude(id, { actor = 'owner' } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status === 'excluded') return this.#view(entry, at);
    if (entry.status !== 'proposed' && entry.status !== 'approved') fail('context/invalid-transition', `cannot exclude a ${entry.status} entry`);
    entry.status = 'excluded';
    entry.excludedAt = at;
    entry.updatedAt = at;
    this.#auditEvent('exclude', at, { entryId: entry.id, actor: authorisedActor, layer: entry.layer });
    this.#finish();
    return this.#view(entry, at);
  }

  expire(id, { actor = 'owner' } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status === 'expired') return this.#view(entry, at);
    if (entry.status !== 'proposed' && entry.status !== 'approved') fail('context/invalid-transition', `cannot expire a ${entry.status} entry`);
    const fromStatus = entry.status;
    entry.status = 'expired';
    entry.expiredAt = at;
    entry.pinned = false;
    entry.updatedAt = at;
    this.#auditEvent('expire', at, { entryId: entry.id, layer: entry.layer, actor: authorisedActor, fromStatus });
    this.#finish();
    return this.#view(entry, at);
  }

  revoke(id, { actor = 'owner' } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status === 'revoked') return this.#view(entry, at);
    if (entry.status === 'deleted') fail('context/invalid-transition', 'cannot revoke a deleted entry');
    entry.status = 'revoked';
    entry.revokedAt = at;
    entry.pinned = false;
    entry.updatedAt = at;
    this.#auditEvent('revoke', at, { entryId: entry.id, actor: authorisedActor, layer: entry.layer });
    this.#finish();
    return this.#view(entry, at);
  }

  // Purge content immediately; only a minimal tombstone (id, layer, timestamps)
  // and a content-free audit line remain.
  delete(id, { actor = 'owner' } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status === 'deleted') return this.#view(entry, at);
    const tombstone = {
      id: entry.id,
      layer: entry.layer,
      status: 'deleted',
      createdAt: entry.createdAt,
      updatedAt: at,
      deletedAt: at,
    };
    this.#entries.set(entry.id, tombstone);
    this.#auditEvent('delete', at, { entryId: entry.id, actor: authorisedActor, layer: entry.layer });
    this.#finish();
    return this.#view(tombstone, at);
  }

  review(id, { actor = 'owner', intervalDays } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const entry = this.#entryOrFail(id);
    if (entry.status !== 'proposed' && entry.status !== 'approved') fail('context/invalid-transition', `cannot review a ${entry.status} entry`);
    const interval = intervalDays == null ? entry.reviewIntervalDays : requireInteger(intervalDays, 'intervalDays', 1, 3650);
    entry.lastReviewedAt = at;
    entry.reviewAt = new Date(Date.parse(at) + interval * DAY_MS).toISOString();
    entry.reviewIntervalDays = interval;
    entry.updatedAt = at;
    this.#auditEvent('review', at, { entryId: entry.id, actor: authorisedActor, layer: entry.layer });
    this.#finish();
    return this.#view(entry, at);
  }

  // Explicit cross-project transfer. A copy is created in the destination
  // project; nothing is visible there before this call. Only trusted, approved
  // copies arrive approved; reviewed/untrusted copies arrive proposed.
  transfer(id, { toProjectId, actor = 'owner', explicit = false } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    if (explicit !== true) fail('context/explicit-transfer-required', 'cross-project transfer requires explicit: true');
    const destinationProjectId = normalizeScopeValue(toProjectId, 'toProjectId', 'context/invalid-transfer');
    const source = this.#entryOrFail(id);
    if (source.status !== 'approved') fail('context/invalid-transition', `cannot transfer a ${source.status} entry; only approved entries may be transferred`);
    if (source.layer !== 'project_knowledge' && source.layer !== 'shared_knowledge') {
      fail('context/untransferable-layer', `layer ${source.layer} cannot be transferred between projects`);
    }
    const fromProjectId = source.layer === 'project_knowledge' ? source.scope.projectId : null;
    if (fromProjectId != null && fromProjectId === destinationProjectId) {
      fail('context/invalid-transfer', 'source and destination project must differ');
    }
    const copyId = this.#nextId('entry');
    const approvedCopy = source.trustLevel === 'trusted' && !CONTEXT_EXTERNAL_SOURCE_TYPES.includes(source.source.type);
    const copy = {
      id: copyId,
      layer: 'project_knowledge',
      category: source.category,
      title: source.title,
      content: source.content,
      topic: source.topic,
      tags: [...source.tags],
      scope: { projectId: destinationProjectId },
      source: { ...source.source },
      owner: source.owner,
      trustLevel: source.trustLevel,
      status: approvedCopy ? 'approved' : 'proposed',
      pinned: false,
      providerDestination: source.providerDestination,
      createdAt: at,
      updatedAt: at,
      approvedBy: approvedCopy ? authorisedActor : null,
      approvedAt: approvedCopy ? at : null,
      reviewAt: new Date(Date.parse(at) + source.reviewIntervalDays * DAY_MS).toISOString(),
      lastReviewedAt: null,
      reviewIntervalDays: source.reviewIntervalDays,
      expiresAt: source.expiresAt ?? null,
      excludedAt: null,
      revokedAt: null,
      expiredAt: null,
      deletedAt: null,
      transferredFrom: {
        entryId: source.id,
        fromProjectId,
        toProjectId: destinationProjectId,
        transferredBy: authorisedActor,
        transferredAt: at,
      },
      redaction: { ...source.redaction, kinds: [...source.redaction.kinds] },
    };
    this.#entries.set(copyId, copy);
    this.#auditEvent('transfer', at, {
      entryId: source.id,
      newEntryId: copyId,
      fromProjectId,
      toProjectId: destinationProjectId,
      actor: authorisedActor,
      approved: approvedCopy,
    });
    this.#finish();
    return { transferred: true, source: this.#view(source, at), entry: this.#view(copy, at) };
  }

  // ------------------------------------------------------------------------
  // Provider policies
  // ------------------------------------------------------------------------
  setProjectPolicy({ projectId, approvedProviderDestinations, sensitivity = 'sensitive', actor = 'owner' } = {}) {
    const at = this.#now();
    this.#assertActor(actor);
    const destinationProjectId = normalizeScopeValue(projectId, 'projectId', 'context/invalid-policy');
    if (!CONTEXT_PROJECT_SENSITIVITIES.includes(sensitivity)) fail('context/invalid-policy', `sensitivity must be one of: ${CONTEXT_PROJECT_SENSITIVITIES.join(', ')}`);
    if (!Array.isArray(approvedProviderDestinations) || approvedProviderDestinations.length === 0) {
      fail('context/invalid-policy', 'approvedProviderDestinations must be a non-empty array');
    }
    const destinations = [];
    for (const dest of approvedProviderDestinations) {
      const normalized = normalizeDestination(dest, 'context/invalid-policy');
      if (!destinations.includes(normalized)) destinations.push(normalized);
    }
    const policy = { projectId: destinationProjectId, sensitivity, approvedProviderDestinations: destinations, updatedAt: at };
    this.#policies.set(destinationProjectId, policy);
    this.#auditEvent('policy_update', at, {
      projectId: destinationProjectId, actor, sensitivity, providerDestinationCount: destinations.length,
    });
    this.#finish();
    return clone(policy);
  }

  getProjectPolicy(projectId) {
    if (typeof projectId !== 'string' || !SCOPE_VALUE_RE.test(projectId)) fail('context/invalid-argument', 'projectId must be a safe identifier');
    const policy = this.#policies.get(projectId);
    return policy ? clone(policy) : null;
  }

  listProjectPolicies() {
    return [...this.#policies.values()].sort((a, b) => a.projectId.localeCompare(b.projectId)).map((policy) => clone(policy));
  }

  // ------------------------------------------------------------------------
  // Retrieval, summaries, listing and export
  // ------------------------------------------------------------------------
  retrieve(input = {}) {
    assertKeys(input, RETRIEVE_KEYS, 'context/invalid-argument', 'retrieve input');
    const at = this.#now();
    this.#expireDue(at);
    const scope = normalizeEnvelopeScope(input.scope);
    const providerDestination = normalizeDestination(input.providerDestination);
    if (input.query != null && (typeof input.query !== 'string' || input.query.length > 500)) {
      fail('context/invalid-argument', 'query must be text of at most 500 characters');
    }
    const query = (input.query ?? '').trim();
    const limit = input.limit == null ? CONTEXT_DEFAULTS.retrieveLimit : requireInteger(input.limit, 'limit', 1, 100);
    const maxContentChars = input.maxContentChars == null
      ? null
      : requireInteger(input.maxContentChars, 'maxContentChars', 1, MAX_CONTENT);
    if (input.includeOverridden != null && typeof input.includeOverridden !== 'boolean') fail('context/invalid-argument', 'includeOverridden must be boolean');
    const includeOverridden = input.includeOverridden !== false;
    const gate = this.#policyGate(scope, providerDestination);
    if (!gate.allowed) {
      return {
        allowed: false,
        ...gate.denial,
        revision: this.#revision,
        indexGeneration: this.#indexGeneration,
        at,
        query,
        scope,
        providerDestination,
        maxContentChars,
        requirements: [],
        items: [],
        contradictions: [],
        total: 0,
        returned: 0,
        counts: { requirements: 0, memoriesTotal: 0, memoriesReturned: 0, contradictions: 0 },
      };
    }
    const requirements = this.#prepareRequirements(input.currentRequirements, at);
    const cacheKey = contextStableStringify({
      op: 'retrieve', revision: this.#revision, indexGeneration: this.#indexGeneration,
      at, scope, providerDestination, query, limit, includeOverridden, maxContentChars, requirements,
    });
    if (this.#retrievalCache.has(cacheKey)) return clone(this.#retrievalCache.get(cacheKey));
    const clip = (text) => (maxContentChars != null && text.length > maxContentChars ? text.slice(0, maxContentChars) : text);

    const terms = [...new Set(queryTerms(query))];
    const scoredRequirements = [];
    for (const requirement of requirements) {
      const tokens = queryTerms(`${requirement.topic ?? ''} ${requirement.text}`);
      let score = 0;
      let matched = true;
      for (const term of terms) {
        const hits = termCount(tokens, term);
        if (hits === 0) { matched = false; break; }
        score += hits;
      }
      if (matched) scoredRequirements.push({ ...requirement, score });
    }

    const candidates = [];
    for (const entry of this.#eligibleEntries(scope, providerDestination)) {
      const titleTokens = queryTerms(entry.title);
      const topicTokens = queryTerms(entry.topic ?? '');
      const tagTokens = queryTerms((entry.tags ?? []).join(' '));
      const contentTokens = queryTerms(entry.content);
      let score = 0;
      let matched = true;
      for (const term of terms) {
        const hits = termCount(titleTokens, term) * 3 + termCount(topicTokens, term) * 2
          + termCount(tagTokens, term) * 2 + termCount(contentTokens, term);
        if (hits === 0) { matched = false; break; }
        score += hits;
      }
      if (matched) candidates.push({ entry, score, overriddenBy: null });
    }

    const contradictionRecords = [];
    const byTopic = new Map();
    for (const requirement of scoredRequirements) {
      if (!requirement.topic) continue;
      const key = fold(requirement.topic);
      if (!byTopic.has(key)) byTopic.set(key, requirement);
    }
    for (const candidate of candidates) {
      const requirement = candidate.entry.topic ? byTopic.get(fold(candidate.entry.topic)) : null;
      if (!requirement) continue;
      if (fold(requirement.text) === fold(candidate.entry.content)) continue;
      candidate.overriddenBy = requirement.id;
      contradictionRecords.push({
        type: 'requirement_overrides_memory',
        topic: candidate.entry.topic,
        resolution: 'current_authorized_requirement_wins',
        resolved: true,
        requirement: {
          id: requirement.id, text: clip(requirement.text), topic: requirement.topic,
          authorizedBy: requirement.authorizedBy, authorizedAt: requirement.authorizedAt,
          sourceRef: requirement.sourceRef, score: requirement.score,
        },
        memory: {
          id: candidate.entry.id, title: candidate.entry.title, content: clip(candidate.entry.content),
          layer: candidate.entry.layer, owner: candidate.entry.owner,
          createdAt: candidate.entry.createdAt, updatedAt: candidate.entry.updatedAt,
          reviewAt: candidate.entry.reviewAt, stale: staleAt(candidate.entry, at),
          trustLevel: candidate.entry.trustLevel, source: { ...candidate.entry.source },
        },
        message: `Current authorized requirement ${requirement.id} (${requirement.authorizedAt}, ${requirement.sourceRef}) overrides memory ${candidate.entry.id} (${candidate.entry.updatedAt}, ${candidate.entry.source.type}${candidate.entry.source.ref ? `:${candidate.entry.source.ref}` : ''}).`,
      });
    }

    const memoryGroups = new Map();
    for (const candidate of candidates) {
      if (candidate.overriddenBy || !candidate.entry.topic) continue;
      const key = fold(candidate.entry.topic);
      if (!memoryGroups.has(key)) memoryGroups.set(key, []);
      memoryGroups.get(key).push(candidate);
    }
    for (const group of memoryGroups.values()) {
      const distinct = new Set(group.map((candidate) => fold(candidate.entry.content)));
      if (distinct.size < 2) continue;
      const records = group.map((candidate) => ({
        id: candidate.entry.id, title: candidate.entry.title, content: clip(candidate.entry.content),
        layer: candidate.entry.layer, owner: candidate.entry.owner,
        createdAt: candidate.entry.createdAt, updatedAt: candidate.entry.updatedAt,
        reviewAt: candidate.entry.reviewAt, stale: staleAt(candidate.entry, at),
        trustLevel: candidate.entry.trustLevel, source: { ...candidate.entry.source },
      })).sort((a, b) => a.id.localeCompare(b.id));
      contradictionRecords.push({
        type: 'memory_conflict',
        topic: group[0].entry.topic,
        resolution: 'unresolved',
        resolved: false,
        records,
        message: `Memory records for topic "${group[0].entry.topic}" disagree; compare dates and sources before use.`,
      });
    }

    const trustRank = { trusted: 2, reviewed: 1, untrusted: 0 };
    const sorted = candidates.slice().sort((a, b) => {
      if (Boolean(a.overriddenBy) !== Boolean(b.overriddenBy)) return a.overriddenBy ? 1 : -1;
      const staleDifference = Number(staleAt(a.entry, at)) - Number(staleAt(b.entry, at));
      if (staleDifference !== 0) return staleDifference;
      if (a.entry.pinned !== b.entry.pinned) return a.entry.pinned ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      const trustDifference = trustRank[b.entry.trustLevel] - trustRank[a.entry.trustLevel];
      if (trustDifference !== 0) return trustDifference;
      const recency = Date.parse(b.entry.updatedAt) - Date.parse(a.entry.updatedAt);
      if (recency !== 0) return recency;
      return a.entry.id.localeCompare(b.entry.id);
    });
    const visibleMemories = includeOverridden ? sorted : sorted.filter((candidate) => !candidate.overriddenBy);
    const limited = visibleMemories.slice(0, limit);

    const items = [];
    const requirementItems = scoredRequirements.map((requirement) => {
      const content = clip(requirement.text);
      return {
        itemType: 'current_requirement',
        id: requirement.id,
        title: null,
        content,
        excerpt: content.slice(0, 160),
        truncated: content.length < requirement.text.length,
        topic: requirement.topic,
        source: { type: 'current_requirement', ref: requirement.sourceRef, capturedAt: requirement.authorizedAt },
        sourceRef: requirement.sourceRef,
        authorizedBy: requirement.authorizedBy,
        authorizedAt: requirement.authorizedAt,
        trustLevel: 'trusted',
        layer: 'current_requirement',
        pinned: false,
        stale: false,
        overridden: false,
        overriddenBy: null,
        score: requirement.score,
      };
    });
    for (const requirementItem of requirementItems) items.push(requirementItem);
    for (const candidate of limited) {
      const view = this.#view(candidate.entry, at);
      const truncated = maxContentChars != null && view.content != null && view.content.length > maxContentChars;
      const content = truncated ? view.content.slice(0, maxContentChars) : view.content;
      items.push({
        ...view,
        content,
        excerpt: content == null ? null : content.slice(0, 160),
        truncated,
        ...(truncated ? { originalSizeBytes: view.sizeBytes } : {}),
        itemType: 'memory',
        score: candidate.score,
        overridden: candidate.overriddenBy != null,
        overriddenBy: candidate.overriddenBy,
      });
    }
    items.forEach((item, index) => { item.rank = index + 1; });

    const result = {
      allowed: true,
      revision: this.#revision,
      indexGeneration: this.#indexGeneration,
      at,
      query,
      terms,
      scope,
      providerDestination,
      maxContentChars,
      requirements: requirementItems,
      items,
      contradictions: contradictionRecords,
      total: visibleMemories.length,
      returned: limited.length,
      counts: {
        requirements: requirementItems.length,
        memoriesTotal: visibleMemories.length,
        memoriesReturned: limited.length,
        contradictions: contradictionRecords.length,
      },
    };
    this.#retrievalCache.set(cacheKey, clone(result));
    return result;
  }

  summarize(input = {}) {
    assertKeys(input, ['scope', 'providerDestination'], 'context/invalid-argument', 'summarize input');
    const at = this.#now();
    this.#expireDue(at);
    const scope = normalizeEnvelopeScope(input.scope);
    const providerDestination = normalizeDestination(input.providerDestination);
    const gate = this.#policyGate(scope, providerDestination);
    const zeroLayers = Object.fromEntries(CONTEXT_LAYERS.map((layer) => [layer, 0]));
    const zeroTrust = Object.fromEntries(CONTEXT_TRUST_LEVELS.map((level) => [level, 0]));
    if (!gate.allowed) {
      return {
        allowed: false, ...gate.denial, revision: this.#revision, indexGeneration: this.#indexGeneration,
        at, scope, providerDestination, total: 0, stale: 0, pinned: 0,
        byLayer: zeroLayers, byTrust: zeroTrust, entries: [],
      };
    }
    const cacheKey = contextStableStringify({
      op: 'summarize', revision: this.#revision, indexGeneration: this.#indexGeneration, at, scope, providerDestination,
    });
    if (this.#summaryCache.has(cacheKey)) return clone(this.#summaryCache.get(cacheKey));
    const entries = this.#eligibleEntries(scope, providerDestination)
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((entry) => ({
        id: entry.id, title: entry.title, layer: entry.layer, category: entry.category,
        trustLevel: entry.trustLevel, providerDestination: entry.providerDestination,
        source: { ...entry.source }, owner: entry.owner, reviewAt: entry.reviewAt,
        updatedAt: entry.updatedAt, stale: staleAt(entry, at), pinned: entry.pinned,
        sizeBytes: utf8Size(entry.content),
      }));
    const byLayer = { ...zeroLayers };
    const byTrust = { ...zeroTrust };
    let stale = 0;
    let pinned = 0;
    for (const entry of entries) {
      byLayer[entry.layer] += 1;
      byTrust[entry.trustLevel] += 1;
      if (entry.stale) stale += 1;
      if (entry.pinned) pinned += 1;
    }
    const result = {
      allowed: true, revision: this.#revision, indexGeneration: this.#indexGeneration, at, scope,
      providerDestination, total: entries.length, stale, pinned, byLayer, byTrust, entries,
    };
    this.#summaryCache.set(cacheKey, clone(result));
    return result;
  }

  list({ scope, layer, status, includeDeleted = false, limit = CONTEXT_DEFAULTS.listLimit } = {}) {
    if (typeof includeDeleted !== 'boolean') fail('context/invalid-argument', 'includeDeleted must be boolean');
    if (layer != null && !CONTEXT_LAYERS.includes(layer)) fail('context/invalid-argument', `layer must be one of: ${CONTEXT_LAYERS.join(', ')}`);
    if (status != null && !CONTEXT_STATUSES.includes(status)) fail('context/invalid-argument', `status must be one of: ${CONTEXT_STATUSES.join(', ')}`);
    const cap = requireInteger(limit, 'limit', 1, 500);
    const at = this.#now();
    this.#expireDue(at);
    const envelope = scope == null ? null : normalizeEnvelopeScope(scope);
    const rows = [];
    for (const entry of this.#entries.values()) {
      if (entry.status === 'deleted' && !includeDeleted) continue;
      if (layer != null && entry.layer !== layer) continue;
      if (status != null && entry.status !== status) continue;
      if (envelope != null && (entry.status === 'deleted' || !entryMatchesScope(entry, envelope))) continue;
      rows.push(entry);
    }
    rows.sort((a, b) => a.layer.localeCompare(b.layer) || a.id.localeCompare(b.id));
    return rows.slice(0, cap).map((entry) => this.#view(entry, at));
  }

  get(id) {
    if (typeof id !== 'string' || !ENTRY_ID_RE.test(id)) fail('context/invalid-argument', 'id must be a safe entry identifier');
    const at = this.#now();
    this.#expireDue(at);
    const entry = this.#entries.get(id);
    return entry ? this.#view(entry, at) : null;
  }

  exportBundle({ scope, providerDestination, includeProposed = false, actor = 'owner' } = {}) {
    if (typeof includeProposed !== 'boolean') fail('context/invalid-argument', 'includeProposed must be boolean');
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    const envelope = normalizeEnvelopeScope(scope);
    const destination = normalizeDestination(providerDestination);
    const gate = this.#policyGate(envelope, destination);
    if (!gate.allowed) {
      return {
        allowed: false, ...gate.denial, format: CONTEXT_EXPORT_FORMAT, version: CONTEXT_EXPORT_VERSION,
        revision: this.#revision, exportedAt: at, scope: envelope, providerDestination: destination,
        total: 0, entries: [],
      };
    }
    const selected = this.#eligibleEntries(envelope, destination).slice();
    if (includeProposed) selected.push(...this.#proposedEntries(envelope, destination));
    selected.sort((a, b) => a.id.localeCompare(b.id));
    this.#auditEvent('export', at, { actor: authorisedActor, entryCount: selected.length, includeProposed });
    this.#finish();
    return {
      allowed: true,
      format: CONTEXT_EXPORT_FORMAT,
      version: CONTEXT_EXPORT_VERSION,
      exportedAt: at,
      revision: this.#revision,
      scope: envelope,
      providerDestination: destination,
      includeProposed,
      total: selected.length,
      entries: selected.map((entry) => this.#view(entry, at)),
    };
  }

  rebuild({ actor = 'owner' } = {}) {
    const at = this.#now();
    this.#expireDue(at);
    const authorisedActor = this.#assertActor(actor);
    this.#summaryCache.clear();
    this.#retrievalCache.clear();
    this.#indexGeneration += 1;
    let indexed = 0;
    for (const entry of this.#entries.values()) if (entry.status === 'approved') indexed += 1;
    this.#auditEvent('rebuild', at, { actor: authorisedActor, indexGeneration: this.#indexGeneration, indexed });
    this.#finish();
    return { rebuilt: true, at, revision: this.#revision, indexGeneration: this.#indexGeneration, indexed };
  }

  auditLog({ limit } = {}) {
    if (limit == null) return clone(this.#audit);
    requireInteger(limit, 'limit', 1, 10000);
    return clone(this.#audit.slice(-limit));
  }

  cacheStats() {
    return {
      revision: this.#revision,
      indexGeneration: this.#indexGeneration,
      summaries: this.#summaryCache.size,
      retrievals: this.#retrievalCache.size,
    };
  }

  diagnostics() {
    const byStatus = Object.fromEntries(CONTEXT_STATUSES.map((status) => [status, 0]));
    const byLayer = Object.fromEntries(CONTEXT_LAYERS.map((layer) => [layer, 0]));
    for (const entry of this.#entries.values()) {
      byStatus[entry.status] += 1;
      byLayer[entry.layer] += 1;
    }
    return {
      schema: 'shall.contextManager.diagnostics.v1',
      at: this.#now(),
      revision: this.#revision,
      indexGeneration: this.#indexGeneration,
      counts: { entries: this.#entries.size, audit: this.#audit.length, policies: this.#policies.size, byStatus, byLayer },
      cache: this.cacheStats(),
      audit: this.auditLog(),
    };
  }

  exportState() {
    return clone({
      schema: CONTEXT_MANAGER_STATE_SCHEMA,
      revision: this.#revision,
      indexGeneration: this.#indexGeneration,
      counters: { ...this.#counters },
      entries: [...this.#entries.values()],
      audit: this.#audit,
      policies: [...this.#policies.values()].sort((a, b) => a.projectId.localeCompare(b.projectId)),
    });
  }

  serialize() {
    return contextStableStringify(this.exportState());
  }

  static restore(input, options = {}) {
    let state = input;
    if (typeof state === 'string') {
      try { state = JSON.parse(state); } catch { fail('context/invalid-state', 'state is not valid JSON'); }
    }
    const code = 'context/invalid-state';
    assertKeys(state, ['schema', 'revision', 'indexGeneration', 'counters', 'entries', 'audit', 'policies'], code, 'state');
    if (state.schema !== CONTEXT_MANAGER_STATE_SCHEMA) fail(code, 'unsupported context manager state schema');
    if (!Number.isInteger(state.revision) || state.revision < 0) fail(code, 'revision must be a non-negative integer');
    if (!Number.isInteger(state.indexGeneration) || state.indexGeneration < 0) fail(code, 'indexGeneration must be a non-negative integer');
    if (!isPlain(state.counters) || !Number.isInteger(state.counters.entry) || state.counters.entry < 0
      || !Number.isInteger(state.counters.audit) || state.counters.audit < 0
      || Object.keys(state.counters).length !== 2) fail(code, 'counters are invalid');
    if (!Array.isArray(state.entries)) fail(code, 'entries must be an array');
    if (!Array.isArray(state.audit)) fail(code, 'audit must be an array');
    if (!Array.isArray(state.policies)) fail(code, 'policies must be an array');
    const seen = new Set();
    for (const entry of state.entries) validateRestoredEntry(entry, seen);
    const auditIds = new Set();
    state.audit.forEach((record, index) => {
      assertKeys(record, AUDIT_KEYS, code, 'audit record');
      if (!isPlain(record) || typeof record.id !== 'string' || !ENTRY_ID_RE.test(record.id)) fail(code, 'audit record id is invalid');
      if (auditIds.has(record.id)) fail(code, 'audit record id is duplicated');
      auditIds.add(record.id);
      if (record.seq !== index + 1) fail(code, 'audit sequence is not contiguous');
      if (!AUDIT_ACTIONS.includes(record.action)) fail(code, 'audit action is invalid');
      if (!isIso(record.at)) fail(code, 'audit timestamp is invalid');
    });
    const policyProjects = new Set();
    for (const policy of state.policies) {
      validateRestoredPolicy(policy);
      if (policyProjects.has(policy.projectId)) fail(code, 'duplicate policy projectId');
      policyProjects.add(policy.projectId);
    }
    const manager = new ContextManager(options);
    manager.#entries = new Map(state.entries.map((entry) => [entry.id, clone(entry)]));
    manager.#audit = clone(state.audit);
    manager.#auditIds = auditIds;
    manager.#policies = new Map(state.policies.map((policy) => [policy.projectId, clone(policy)]));
    manager.#counters = { entry: state.counters.entry, audit: state.counters.audit };
    manager.#revision = state.revision;
    manager.#indexGeneration = state.indexGeneration;
    return manager;
  }
}

export function createContextManager(options = {}) {
  return new ContextManager(options);
}

// V10 P1-02 (V7-A2-09) — pure deterministic Universal Search core.
//
// Scope: pure, offline, deterministic and read-only. No filesystem, network,
// process environment, randomness or wall-clock reads. All data is injected by
// the caller. No UI, persistence, HTTP route or runtime wiring lives here.
//
// Security boundary:
//   - records are authorized for (workspaceId, user) BEFORE they are indexed;
//   - deleted/revoked records and restricted/private records the user cannot
//     access are dropped before tokenization, snippets or counts exist;
//   - unauthorized ids, titles, bodies, counts and vocabulary never enter the
//     index, the result page, suggestions or the digest;
//   - secret-like text in indexed display fields is redacted before indexing,
//     so snippets and highlights can never echo the raw secret.
//
// Public surface:
//   UNIVERSAL_SEARCH_SCHEMA / UNIVERSAL_SEARCH_INDEX_SCHEMA / UNIVERSAL_SEARCH_VERSION
//   UNIVERSAL_SEARCH_CATEGORIES / UNIVERSAL_SEARCH_CATEGORY_ALIASES
//   UNIVERSAL_SEARCH_CATEGORY_LABELS / UNIVERSAL_SEARCH_FIELD_WEIGHTS
//   UNIVERSAL_SEARCH_MATCH_KINDS / UNIVERSAL_SEARCH_SORTS / UNIVERSAL_SEARCH_DEFAULTS
//   UniversalSearchError, normalizeSearchText, tokenizeSearchText, redactSecrets
//   isRecordAuthorizedForUniversalSearch
//   buildUniversalSearchIndex, searchUniversalSearch, universalSearch

import { createHash } from 'node:crypto';

export const UNIVERSAL_SEARCH_SCHEMA = 'shall.universalSearch.result.v1';
export const UNIVERSAL_SEARCH_INDEX_SCHEMA = 'shall.universalSearch.index.v1';
export const UNIVERSAL_SEARCH_VERSION = 1;

export const UNIVERSAL_SEARCH_CATEGORIES = Object.freeze([
  'projects',
  'chats',
  'tasks',
  'prompts',
  'templates',
  'files',
  'memory',
  'plugins',
]);

export const UNIVERSAL_SEARCH_CATEGORY_ALIASES = Object.freeze({
  projects: 'projects',
  project: 'projects',
  chats: 'chats',
  chat: 'chats',
  conversations: 'chats',
  conversation: 'chats',
  tasks: 'tasks',
  task: 'tasks',
  prompts: 'prompts',
  prompt: 'prompts',
  templates: 'templates',
  template: 'templates',
  files: 'files',
  file: 'files',
  file_metadata: 'files',
  memory: 'memory',
  memories: 'memory',
  plugins: 'plugins',
  plugin: 'plugins',
});

export const UNIVERSAL_SEARCH_CATEGORY_LABELS = Object.freeze({
  projects: Object.freeze({ en: 'Projects', ar: 'المشاريع' }),
  chats: Object.freeze({ en: 'Chats', ar: 'المحادثات' }),
  tasks: Object.freeze({ en: 'Tasks', ar: 'المهام' }),
  prompts: Object.freeze({ en: 'Prompts', ar: 'المطالبات' }),
  templates: Object.freeze({ en: 'Templates', ar: 'القوالب' }),
  files: Object.freeze({ en: 'Files', ar: 'الملفات' }),
  memory: Object.freeze({ en: 'Memory', ar: 'الذاكرة' }),
  plugins: Object.freeze({ en: 'Plugins', ar: 'الإضافات' }),
});

export const UNIVERSAL_SEARCH_FIELD_WEIGHTS = Object.freeze({
  id: 8,
  title: 12,
  description: 4,
  tags: 7,
  body: 2,
  path: 5,
  mimeType: 2,
  extension: 3,
  model: 2,
  scope: 1,
  capabilities: 5,
  publisher: 2,
});

export const UNIVERSAL_SEARCH_MATCH_KINDS = Object.freeze([
  'exact_field',
  'phrase',
  'exact',
  'prefix',
  'token',
  'typo',
]);

export const UNIVERSAL_SEARCH_SORTS = Object.freeze(['relevance', 'recent']);

export const UNIVERSAL_SEARCH_DEFAULTS = Object.freeze({
  limit: 20,
  maxLimit: 100,
  maxQueryChars: 500,
  maxQueryTokens: 16,
  snippetChars: 160,
  maxFieldChars: 4000,
  maxUpdatedWithinDays: 3650,
});

export class UniversalSearchError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'UniversalSearchError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new UniversalSearchError(code, message, details);
}

const CATEGORY_INDEX = Object.freeze(
  Object.fromEntries(UNIVERSAL_SEARCH_CATEGORIES.map((category, index) => [category, index])),
);

const CATEGORY_CONFIG = Object.freeze({
  projects: Object.freeze({ singular: 'project', fields: Object.freeze(['title', 'description', 'tags', 'body', 'path']) }),
  chats: Object.freeze({ singular: 'chat', fields: Object.freeze(['title', 'description', 'tags', 'body']) }),
  tasks: Object.freeze({ singular: 'task', fields: Object.freeze(['title', 'description', 'tags', 'body']) }),
  prompts: Object.freeze({ singular: 'prompt', fields: Object.freeze(['title', 'description', 'tags', 'body', 'model']) }),
  templates: Object.freeze({ singular: 'template', fields: Object.freeze(['title', 'description', 'tags', 'body', 'model']) }),
  files: Object.freeze({ singular: 'file', fields: Object.freeze(['title', 'description', 'tags', 'path', 'mimeType', 'extension']) }),
  memory: Object.freeze({ singular: 'memory', fields: Object.freeze(['title', 'description', 'tags', 'body', 'scope']) }),
  plugins: Object.freeze({ singular: 'plugin', fields: Object.freeze(['title', 'description', 'tags', 'body', 'capabilities', 'publisher']) }),
});

const EXCLUDED_STATUSES = new Set(['deleted', 'revoked', 'trashed', 'purged', 'removed']);
const WORKSPACE_VISIBILITIES = new Set(['workspace', 'team', 'shared', 'organization', 'public']);
const PRIVATE_VISIBILITIES = new Set(['private', 'personal']);
const RESTRICTED_VISIBILITIES = new Set(['restricted', 'confidential', 'secret']);
const MATCH_KIND_PRIORITY = Object.freeze({
  exact_field: 6,
  phrase: 5,
  exact: 4,
  prefix: 3,
  token: 2,
  typo: 1,
});

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round(value, digits = 6) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) {
    const out = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function zeroCategoryCounts() {
  const counts = {};
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) counts[category] = 0;
  return counts;
}

function stringList(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string');
  return [];
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

function listValue(value, label) {
  if (value === undefined || value === null) return [];
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string') fail('universalSearch/invalid-filter', `${label} must contain strings only`);
      if (item.trim()) out.push(item);
    }
    return out;
  }
  fail('universalSearch/invalid-filter', `${label} must be a string or an array of strings`);
}

// ---------------------------------------------------------------------------
// Secret redaction (display text only; original records are never mutated)
// ---------------------------------------------------------------------------

const SECRET_RULES = [
  [/-----BEGIN[-\sA-Z0-9]{0,60}PRIVATE KEY-----[\s\S]*?(?:-----END[-\sA-Z0-9]{0,60}PRIVATE KEY-----|$)/gi, '[redacted-private-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [redacted]'],
  [/\bBasic\s+[A-Za-z0-9+/=]{12,}/gi, 'Basic [redacted]'],
  [/\bAuthorization\s*[:=]\s*[^\s,;]{8,}/gi, 'Authorization: [redacted]'],
  [/\b(?:sk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, '[redacted]'],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, '[redacted]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[redacted]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g, '[redacted]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, '[redacted-jwt]'],
  [/\b(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@'],
  [/\b(password|passwd|passphrase|pwd|client[_-]?secret|secret|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|private[_-]?key|credential)s?\s*[:=]\s*["']?[^\s"'`,;]{3,}/gi, '$1: [redacted]'],
];

/**
 * Remove secret-like payloads before text is indexed or displayed. This is a
 * bounded pattern-based safety net, not a substitute for not collecting
 * secrets. It never mutates the input.
 */
export function redactSecrets(value) {
  let text = typeof value === 'string' ? value : value == null ? '' : String(value);
  for (const [pattern, replacement] of SECRET_RULES) text = text.replace(pattern, replacement);
  return text;
}

// ---------------------------------------------------------------------------
// Bilingual normalization and tokenization
// ---------------------------------------------------------------------------

const ARABIC_MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const INVISIBLE_MARKS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const TOKEN_SOURCE = '[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M}_\\/.:-]*';
const PART_SPLIT = /[^\p{L}\p{N}]+/u;

/**
 * Normalize English and Arabic text for matching only. The original display
 * text is never rewritten in results/snippets.
 *
 *  - Unicode NFKD; remove Arabic tashkeel/diacritics, Quranic marks, tatweel
 *    and invisible bidi/zero-width marks
 *  - Arabic: unify alef variants, alef maqsura/farsi ya, ta marbuta, hamza
 *    carriers and keheh; Arabic-Indic and Persian digits become ASCII digits
 *  - English: lowercase, strip accents/combining marks, unify curly quotes
 *  - collapse whitespace
 */
export function normalizeSearchText(value) {
  let text = typeof value === 'string' ? value : value == null ? '' : String(value);
  if (!text) return '';
  text = text.normalize('NFKD');
  text = text.replace(INVISIBLE_MARKS, '');
  text = text.replace(ARABIC_MARKS, '');
  text = text.replace(/[\u0622\u0623\u0625\u0671\u0672\u0673]/g, '\u0627');
  text = text.replace(/\u0649/g, '\u064A').replace(/\u06CC/g, '\u064A').replace(/\u06A9/g, '\u0643');
  text = text.replace(/\u0629/g, '\u0647');
  text = text.replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064A');
  text = text.replace(/\p{M}/gu, '');
  text = text.toLowerCase();
  text = text.replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
  text = text.replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0));
  text = text.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"');
  text = text.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

// Normalized comparison text without leading/trailing punctuation.
function normalizeForMatch(value) {
  return normalizeSearchText(value)
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalized match tokens (whole identifier tokens, punctuation preserved). */
export function tokenizeSearchText(value) {
  const normalized = normalizeSearchText(value);
  const matches = normalized.match(new RegExp(TOKEN_SOURCE, 'gu')) ?? [];
  return matches.map((token) => token.replace(/[._/:/-]+$/g, '')).filter(Boolean);
}

function tokenizeField(text) {
  const tokens = [];
  const re = new RegExp(TOKEN_SOURCE, 'gu');
  let match;
  while ((match = re.exec(text)) !== null) {
    const raw = match[0].replace(/[._/:/-]+$/g, '');
    if (!raw) continue;
    const norm = normalizeSearchText(raw).replace(/\s+/g, '');
    if (!norm) continue;
    const parts = splitTokenParts(norm);
    tokens.push({ norm, parts, start: match.index, end: match.index + raw.length });
  }
  return tokens;
}

function splitTokenParts(token) {
  const parts = token.split(PART_SPLIT).filter(Boolean);
  return parts.length ? [...new Set(parts)] : [token];
}

function sanitizeDisplayText(value) {
  return redactSecrets(typeof value === 'string' ? value : '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, UNIVERSAL_SEARCH_DEFAULTS.maxFieldChars);
}

// ---------------------------------------------------------------------------
// Injected time (optional; no implicit clock)
// ---------------------------------------------------------------------------

function instantMs(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

function isoOrNull(value) {
  const time = instantMs(value);
  return time === null ? null : new Date(time).toISOString();
}

function resolveInjectedNow(clock, now) {
  if (clock !== undefined && now !== undefined) {
    fail('universalSearch/invalid-clock', 'supply either clock or now, not both');
  }
  let raw;
  if (clock !== undefined) {
    if (typeof clock !== 'function') fail('universalSearch/invalid-clock', 'clock must be a function');
    try {
      raw = clock();
    } catch {
      fail('universalSearch/invalid-clock', 'clock threw while resolving the current time');
    }
  } else if (now !== undefined) {
    raw = now;
  } else {
    return null;
  }
  const ms = instantMs(raw);
  if (ms === null) fail('universalSearch/invalid-clock', 'clock/now did not resolve to a valid instant');
  return { ms, iso: new Date(ms).toISOString() };
}

// ---------------------------------------------------------------------------
// Principal and record authorization (fail closed)
// ---------------------------------------------------------------------------

function userIdFrom(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (isRecord(value)) return firstString(value.id, value.userId).trim() || null;
  return null;
}

function resolvePrincipal(input) {
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : '';
  if (!workspaceId) fail('universalSearch/invalid-workspace', 'workspaceId is required');
  let userId = null;
  if (input.user !== undefined) {
    userId = userIdFrom(input.user);
    if (!userId) fail('universalSearch/invalid-user', 'user must identify one user');
  }
  if (input.userId !== undefined) {
    const explicit = userIdFrom(input.userId);
    if (!explicit) fail('universalSearch/invalid-user', 'userId must be a non-empty string');
    if (userId && userId !== explicit) fail('universalSearch/invalid-user', 'user and userId disagree');
    userId = explicit;
  }
  if (!userId) fail('universalSearch/invalid-user', 'user or userId is required');
  return { workspaceId, userId };
}

function resolveWorkspaceMembers(input) {
  const raw = input.workspaceMembers !== undefined ? input.workspaceMembers : input.workspaceMemberIds;
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) fail('universalSearch/invalid-workspace-members', 'workspaceMembers must be an array');
  const members = new Set();
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : isRecord(item) ? firstString(item.id, item.userId).trim() : '';
    if (id) members.add(id);
  }
  return members;
}

function idListFromRecord(record, keys) {
  for (const key of keys) {
    if (!(key in record) || record[key] === undefined || record[key] === null) continue;
    const value = record[key];
    const entries = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
    if (entries === null) return [];
    const out = [];
    for (const item of entries) {
      const id = typeof item === 'string' ? item.trim() : isRecord(item) ? firstString(item.userId, item.id).trim() : '';
      if (id) out.push(id);
    }
    return out;
  }
  return null;
}

function recordOwnerIds(record) {
  const ids = [];
  for (const key of ['ownerUserId', 'ownerId', 'createdByUserId', 'createdBy', 'userId']) {
    if (typeof record[key] === 'string' && record[key].trim()) ids.push(record[key].trim());
  }
  return ids;
}

function recordIsDeletedOrRevoked(record) {
  if (record.deleted === true || record.revoked === true) return true;
  if (record.deletedAt !== undefined && record.deletedAt !== null && record.deletedAt !== '') return true;
  if (record.revokedAt !== undefined && record.revokedAt !== null && record.revokedAt !== '') return true;
  if (typeof record.status === 'string' && EXCLUDED_STATUSES.has(record.status.trim().toLowerCase())) return true;
  return false;
}

function recordVisibility(record) {
  if (record.visibility === undefined || record.visibility === null) return 'workspace';
  if (typeof record.visibility !== 'string' || !record.visibility.trim()) return '__invalid__';
  return record.visibility.trim().toLowerCase();
}

/**
 * The pure authorization predicate used before indexing. It checks the record's
 * workspace id, deleted/revoked state and user ACL in that order, and fails
 * closed for unknown visibility values. Workspace membership itself is an
 * optional build input (`workspaceMembers`); pass it when the caller has that
 * fact, otherwise the caller asserts the principal belongs to the workspace.
 */
export function isRecordAuthorizedForUniversalSearch(record, principal = {}) {
  if (!isRecord(record) || !isRecord(principal)) return false;
  if (typeof principal.workspaceId !== 'string' || typeof principal.userId !== 'string') return false;
  const recordWorkspace = typeof record.workspaceId === 'string' ? record.workspaceId.trim() : '';
  if (!recordWorkspace || recordWorkspace !== principal.workspaceId) return false;
  if (recordIsDeletedOrRevoked(record)) return false;

  const userId = principal.userId;
  const deniedIds = idListFromRecord(record, ['deniedUserIds', 'blockedUserIds', 'deniedUsers']);
  if (deniedIds && deniedIds.includes(userId)) return false;

  const allowedIds = idListFromRecord(record, ['allowedUserIds', 'authorizedUserIds', 'sharedWithUserIds', 'sharedWith', 'allowedUsers']);
  if (allowedIds) return allowedIds.includes(userId);

  if (record.restricted === true) return false;
  const visibility = recordVisibility(record);
  if (WORKSPACE_VISIBILITIES.has(visibility)) return true;
  if (PRIVATE_VISIBILITIES.has(visibility)) return recordOwnerIds(record).includes(userId);
  if (RESTRICTED_VISIBILITIES.has(visibility)) return false;
  return false;
}

// ---------------------------------------------------------------------------
// Record field extraction (closed allowlist; files are metadata-only)
// ---------------------------------------------------------------------------

const CATEGORY_BODY_EXTRA_KEYS = Object.freeze({
  chats: Object.freeze(['lastMessage', 'lastMessagePreview', 'messagePreview', 'preview']),
  prompts: Object.freeze(['prompt', 'instructions']),
  templates: Object.freeze(['prompt', 'instructions', 'template']),
  tasks: Object.freeze(['details', 'notes']),
  memory: Object.freeze(['value', 'fact']),
});

function extractFieldText(record, category, field) {
  switch (field) {
    case 'id':
      return typeof record.id === 'string' ? record.id : '';
    case 'title':
      return firstString(record.title, record.name, record.label);
    case 'description':
      return firstString(record.description, record.summary, record.subtitle);
    case 'tags':
      return [...stringList(record.tags), ...stringList(record.keywords)].join(' ');
    case 'path':
      return firstString(record.path, record.filePath, record.relativePath, record.fileName, record.filename);
    case 'body': {
      if (category === 'files') return '';
      const extra = (CATEGORY_BODY_EXTRA_KEYS[category] ?? []).map((key) => record[key]);
      return firstString(record.body, record.content, record.text, record.markdown, ...extra);
    }
    case 'mimeType':
      return firstString(record.mimeType, record.mime);
    case 'extension':
      return firstString(record.extension);
    case 'model':
      return firstString(record.model, record.modelId);
    case 'scope':
      return firstString(record.scope, record.scopeRef);
    case 'publisher':
      return firstString(record.publisher, record.packagePublisher);
    case 'capabilities':
      return stringList(record.capabilities).join(' ');
    default:
      return '';
  }
}

function buildIndexedField(rawValue) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) return null;
  const text = sanitizeDisplayText(rawValue);
  if (!text) return null;
  return {
    text,
    norm: normalizeForMatch(text),
    tokens: tokenizeField(text),
  };
}

function normalizeCategoryValue(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return UNIVERSAL_SEARCH_CATEGORY_ALIASES[key] ?? null;
}

function resolveCategory(value) {
  return normalizeCategoryValue(value);
}

function resolveRecordId(record, row) {
  if (typeof record.id !== 'string' || !record.id.trim()) {
    fail('universalSearch/invalid-record', 'authorized record is missing a string id', { row });
  }
  const id = record.id.trim();
  if (id.length > 200) fail('universalSearch/invalid-record', 'record id exceeds 200 characters', { row });
  return id;
}

function buildEntry(record, category, workspaceId, row) {
  const id = resolveRecordId(record, row);

  // Secret-like identifiers are skipped rather than indexed in the clear.
  if (redactSecrets(id) !== id) return null;

  const fieldNames = ['id', ...CATEGORY_CONFIG[category].fields];
  const fields = {};
  for (const name of fieldNames) {
    const raw = name === 'id' ? id : extractFieldText(record, category, name);
    const built = buildIndexedField(raw);
    if (built) fields[name] = built;
  }

  if (!fields.title) {
    const fallback = buildIndexedField(id);
    if (fallback) fields.title = fallback;
  }

  const type = firstString(record.type).trim().toLowerCase() || CATEGORY_CONFIG[category].singular;

  const rawTags = [...stringList(record.tags), ...stringList(record.keywords)];
  const tags = [];
  const tagKeys = new Set();
  for (const rawTag of rawTags) {
    const clean = sanitizeDisplayText(rawTag);
    if (!clean) continue;
    if (!tags.includes(clean)) tags.push(clean);
    const key = normalizeSearchText(clean);
    if (key) tagKeys.add(key);
  }

  let projectId = null;
  if (typeof record.projectId === 'string' && record.projectId.trim()) projectId = record.projectId.trim();
  else if (typeof record.projectId === 'number' && Number.isFinite(record.projectId)) projectId = String(record.projectId);
  else if (typeof record.project === 'string' && record.project.trim()) projectId = record.project.trim();

  const url = firstString(record.url, record.href, record.deepLink);
  const createdAt = isoOrNull(record.createdAt ?? record.created_at ?? record.created);
  const explicitUpdated = isoOrNull(record.updatedAt ?? record.updated_at ?? record.updated ?? record.modifiedAt ?? record.lastActivityAt ?? record.last_active_at);
  const updatedAt = explicitUpdated ?? createdAt;
  const updatedMs = updatedAt === null ? null : Date.parse(updatedAt);

  return {
    id,
    category,
    type,
    workspaceId,
    projectId,
    title: fields.title ? fields.title.text : sanitizeDisplayText(id),
    url: url ? sanitizeDisplayText(url) : null,
    tags,
    tagKeys: [...tagKeys].sort(compareStrings),
    createdAt,
    updatedAt,
    updatedMs,
    fields,
  };
}

// ---------------------------------------------------------------------------
// Build: authorize -> drop -> index
// ---------------------------------------------------------------------------

const BUILD_OPTION_KEYS = new Set([
  'records', 'workspaceId', 'user', 'userId', 'workspaceMembers', 'workspaceMemberIds', 'now', 'clock',
]);

function assertKnownKeys(object, allowed, label) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) fail('universalSearch/invalid-options', `unsupported ${label}: ${key}`);
  }
}

/**
 * Build an immutable, deterministic index for one workspace and one user.
 * Authorization is applied before fields are read or tokenized. Records that
 * fail workspace matching, deleted/revoked, or user ACL are never represented
 * in the index in any form (including counts or the digest).
 */
export function buildUniversalSearchIndex(input = {}) {
  if (!isRecord(input)) fail('universalSearch/invalid-options', 'index input must be an object');
  assertKnownKeys(input, BUILD_OPTION_KEYS, 'index option');
  if (!Array.isArray(input.records)) fail('universalSearch/invalid-options', 'records must be an array');

  const principal = resolvePrincipal(input);
  const members = resolveWorkspaceMembers(input);
  const now = resolveInjectedNow(input.clock, input.now);

  if (members !== null && !members.has(principal.userId)) {
    return makeEmptyIndex(principal, now);
  }

  const entries = [];
  const seen = new Set();
  for (let row = 0; row < input.records.length; row += 1) {
    const record = input.records[row];
    if (!isRecord(record)) continue;
    if (!isRecordAuthorizedForUniversalSearch(record, principal)) continue;
    const category = resolveCategory(record.category);
    if (!category) fail('universalSearch/invalid-record', 'authorized record has an unsupported category', { row });
    const entry = buildEntry(record, category, principal.workspaceId, row);
    if (!entry) continue;
    const key = `${category}\u0000${entry.id}`;
    if (seen.has(key)) fail('universalSearch/duplicate-record', 'two authorized records share the same category and id', { row, id: entry.id, category });
    seen.add(key);
    entries.push(entry);
  }

  entries.sort((a, b) => CATEGORY_INDEX[a.category] - CATEGORY_INDEX[b.category] || compareStrings(a.id, b.id));

  const counts = zeroCategoryCounts();
  const vocabulary = new Set();
  for (const entry of entries) {
    counts[entry.category] += 1;
    for (const [fieldName, field] of Object.entries(entry.fields)) {
      if (fieldName === 'id') continue;
      for (const token of field.tokens) {
        vocabulary.add(token.norm);
        for (const part of token.parts) if (part) vocabulary.add(part);
      }
    }
  }

  const core = {
    schema: UNIVERSAL_SEARCH_INDEX_SCHEMA,
    version: UNIVERSAL_SEARCH_VERSION,
    builtAt: now ? now.iso : null,
    principal: { workspaceId: principal.workspaceId, userId: principal.userId },
    workspaceId: principal.workspaceId,
    userId: principal.userId,
    recordCount: entries.length,
    counts,
    entries,
    vocabulary: [...vocabulary].sort(compareStrings),
  };
  return deepFreeze({ ...core, digest: sha256(stableStringify(core)) });
}

function makeEmptyIndex(principal, now) {
  const core = {
    schema: UNIVERSAL_SEARCH_INDEX_SCHEMA,
    version: UNIVERSAL_SEARCH_VERSION,
    builtAt: now ? now.iso : null,
    principal: { workspaceId: principal.workspaceId, userId: principal.userId },
    workspaceId: principal.workspaceId,
    userId: principal.userId,
    recordCount: 0,
    counts: zeroCategoryCounts(),
    entries: [],
    vocabulary: [],
  };
  return deepFreeze({ ...core, digest: sha256(stableStringify(core)) });
}

function assertIndex(index) {
  if (!isRecord(index)
    || index.schema !== UNIVERSAL_SEARCH_INDEX_SCHEMA
    || index.version !== UNIVERSAL_SEARCH_VERSION
    || !Array.isArray(index.entries)
    || !Array.isArray(index.vocabulary)
    || !isRecord(index.principal)
    || typeof index.principal.workspaceId !== 'string'
    || typeof index.principal.userId !== 'string') {
    fail('universalSearch/invalid-index', 'searchUniversalSearch requires an index from buildUniversalSearchIndex');
  }
  if (index.builtAt !== null && index.builtAt !== undefined && instantMs(index.builtAt) === null) {
    fail('universalSearch/invalid-index', 'index builtAt is not a valid instant');
  }
  for (const entry of index.entries) {
    if (!isRecord(entry)
      || !isRecord(entry.fields)
      || typeof entry.id !== 'string'
      || typeof entry.category !== 'string'
      || entry.workspaceId !== index.principal.workspaceId) {
      fail('universalSearch/invalid-index', 'index entry is malformed');
    }
  }
}

// ---------------------------------------------------------------------------
// Query parsing and term matching
// ---------------------------------------------------------------------------

function parseQuery(rawQuery) {
  const source = typeof rawQuery === 'string' ? rawQuery : '';
  const capped = source.slice(0, UNIVERSAL_SEARCH_DEFAULTS.maxQueryChars);
  const cleaned = redactSecrets(capped).replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  const normalized = normalizeForMatch(cleaned);
  const allTokens = tokenizeSearchText(cleaned);
  const tokens = [];
  for (const token of allTokens) {
    if (!tokens.includes(token)) tokens.push(token);
    if (tokens.length >= UNIVERSAL_SEARCH_DEFAULTS.maxQueryTokens) break;
  }

  const phrases = [];
  const seenPhrases = new Set();
  const addPhrase = (phraseTokens) => {
    if (phraseTokens.length < 2) return;
    const key = phraseTokens.join('\u0000');
    if (seenPhrases.has(key)) return;
    seenPhrases.add(key);
    phrases.push(phraseTokens);
  };

  const quoted = cleaned.matchAll(/"([^"]*)"|“([^”]*)”|«([^»]*)»/g);
  let sawQuotedPhrase = false;
  for (const match of quoted) {
    const phraseText = match[1] ?? match[2] ?? match[3] ?? '';
    const phraseTokens = tokenizeSearchText(phraseText);
    if (phraseTokens.length < 2) continue;
    if (phraseTokens.every((token) => tokens.includes(token))) {
      addPhrase(phraseTokens);
      sawQuotedPhrase = true;
    }
  }
  if (!sawQuotedPhrase && tokens.length >= 2) addPhrase(tokens.slice());

  const truncated = source.length > UNIVERSAL_SEARCH_DEFAULTS.maxQueryChars
    || allTokens.length > UNIVERSAL_SEARCH_DEFAULTS.maxQueryTokens;

  return { query: cleaned, normalized, tokens, phrases, truncated };
}

function damerauLevenshtein(a, b, maxDistance) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  let previousPrevious = null;
  let previous = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) previous[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array(b.length + 1);
    current[0] = i;
    let rowMin = current[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, previousPrevious[j - 2] + 1);
      }
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    previousPrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

function articleStem(token) {
  return token.startsWith('ال') && token.length >= 5 ? token.slice(2) : token;
}

/**
 * Quality of one normalized query variant against one normalized document
 * variant. 1 exact, 0.93 Arabic definite-article form, 0.72/0.5 prefix
 * (query-prefix / query-longer), 0.55/0.42 bounded Damerau typo.
 */
function termPairQuality(queryTerm, docTerm) {
  if (!queryTerm || !docTerm) return null;
  if (queryTerm === docTerm) return { quality: 1, kind: 'exact' };

  if (queryTerm.length >= 4 && docTerm.length >= 4) {
    const queryStem = articleStem(queryTerm);
    const docStem = articleStem(docTerm);
    if (queryStem !== queryTerm || docStem !== docTerm) {
      if (queryStem.length >= 3 && queryStem === docStem) return { quality: 0.93, kind: 'exact' };
      if (queryStem.length >= 3 && docStem.length >= 3) {
        if (docStem.startsWith(queryStem)) return { quality: 0.7, kind: 'prefix' };
        if (queryStem.startsWith(docStem)) return { quality: 0.5, kind: 'prefix' };
      }
    }
  }

  if (queryTerm.length >= 2 && docTerm.length >= 2 && docTerm.startsWith(queryTerm)) {
    return { quality: 0.72, kind: 'prefix' };
  }
  if (queryTerm.length >= 3 && docTerm.length >= 3 && queryTerm.startsWith(docTerm)) {
    return { quality: 0.5, kind: 'prefix' };
  }

  if (queryTerm.length >= 4 && docTerm.length >= 4) {
    const maxDistance = queryTerm.length <= 6 ? 1 : 2;
    if (Math.abs(queryTerm.length - docTerm.length) <= maxDistance) {
      const distance = damerauLevenshtein(queryTerm, docTerm, maxDistance);
      if (distance <= maxDistance) {
        return { quality: distance === 1 ? 0.55 : 0.42, kind: 'typo' };
      }
    }
  }
  return null;
}

function queryTokenVariants(token) {
  const variants = [{ term: token, factor: 1 }];
  const parts = splitTokenParts(token);
  if (parts.length > 1) {
    for (const part of parts) {
      if (part !== token && part.length >= 2) variants.push({ term: part, factor: 0.8 });
    }
  }
  return variants;
}

function docTokenVariants(token) {
  const variants = [{ term: token.norm, factor: 1 }];
  if (token.parts.length > 1) {
    for (const part of token.parts) {
      if (part !== token.norm && part.length >= 2) variants.push({ term: part, factor: 0.85 });
    }
  }
  return variants;
}

function bestDocTokenMatch(queryVariants, docToken) {
  let best = null;
  for (const queryVariant of queryVariants) {
    for (const docVariant of docTokenVariants(docToken)) {
      const pair = termPairQuality(queryVariant.term, docVariant.term);
      if (!pair) continue;
      const usesPart = queryVariant.factor !== 1 || docVariant.factor !== 1;
      const kind = usesPart && pair.kind === 'exact' ? 'token' : pair.kind;
      const quality = pair.quality * queryVariant.factor * docVariant.factor;
      const candidate = { quality, kind, matchedTerm: docVariant.term };
      if (!best
        || quality > best.quality
        || (quality === best.quality && compareStrings(candidate.matchedTerm, best.matchedTerm) < 0)) {
        best = candidate;
      }
    }
  }
  return best;
}

function sequenceContains(sequence, phrase) {
  if (phrase.length === 0 || phrase.length > sequence.length) return false;
  for (let i = 0; i <= sequence.length - phrase.length; i += 1) {
    let ok = true;
    for (let j = 0; j < phrase.length; j += 1) {
      if (sequence[i + j] !== phrase[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function fieldPhraseSequence(field) {
  const sequence = [];
  for (const token of field.tokens) {
    if (token.parts.length > 1) sequence.push(...token.parts);
    else sequence.push(token.norm);
  }
  return sequence;
}

function matchEntry(entry, parsed, queryVariantsByToken) {
  const fieldNames = Object.keys(entry.fields);
  const reasons = [];
  const matchedFieldSet = new Set();
  let tokenScore = 0;
  let matchedTokenCount = 0;

  for (const queryToken of parsed.tokens) {
    const queryVariants = queryVariantsByToken.get(queryToken);
    let bestFieldContribution = 0;
    for (const fieldName of fieldNames) {
      const field = entry.fields[fieldName];
      let bestForField = null;
      for (const docToken of field.tokens) {
        const candidate = bestDocTokenMatch(queryVariants, docToken);
        if (!candidate) continue;
        if (!bestForField
          || candidate.quality > bestForField.quality
          || (candidate.quality === bestForField.quality && compareStrings(candidate.matchedTerm, bestForField.matchedTerm) < 0)) {
          bestForField = candidate;
        }
      }
      if (!bestForField) continue;
      const weight = round(UNIVERSAL_SEARCH_FIELD_WEIGHTS[fieldName] * bestForField.quality);
      reasons.push({
        field: fieldName,
        kind: bestForField.kind,
        queryTerm: queryToken,
        matchedTerm: bestForField.matchedTerm,
        weight,
      });
      matchedFieldSet.add(fieldName);
      if (weight > bestFieldContribution) bestFieldContribution = weight;
    }
    if (bestFieldContribution > 0) {
      matchedTokenCount += 1;
      tokenScore += bestFieldContribution;
    }
  }

  if (matchedTokenCount === 0) return null;

  for (const phrase of parsed.phrases) {
    for (const fieldName of fieldNames) {
      const field = entry.fields[fieldName];
      if (!sequenceContains(fieldPhraseSequence(field), phrase)) continue;
      const bonus = round(UNIVERSAL_SEARCH_FIELD_WEIGHTS[fieldName] * 0.75);
      if (bonus <= 0) continue;
      reasons.push({
        field: fieldName,
        kind: 'phrase',
        queryTerm: phrase.join(' '),
        matchedTerm: phrase.join(' '),
        weight: bonus,
      });
      tokenScore += bonus;
      matchedFieldSet.add(fieldName);
    }
  }

  for (const fieldName of fieldNames) {
    const field = entry.fields[fieldName];
    if (!field.norm) continue;
    if (field.norm === parsed.normalized) {
      const bonus = round(UNIVERSAL_SEARCH_FIELD_WEIGHTS[fieldName] * 2);
      reasons.push({
        field: fieldName,
        kind: 'exact_field',
        queryTerm: parsed.normalized,
        matchedTerm: parsed.normalized,
        weight: bonus,
      });
      tokenScore += bonus;
      matchedFieldSet.add(fieldName);
    } else if (parsed.normalized.length >= 3 && field.norm.startsWith(parsed.normalized)) {
      const bonus = round(UNIVERSAL_SEARCH_FIELD_WEIGHTS[fieldName] * 0.6);
      reasons.push({
        field: fieldName,
        kind: 'prefix',
        queryTerm: parsed.normalized,
        matchedTerm: parsed.normalized,
        weight: bonus,
      });
      tokenScore += bonus;
      matchedFieldSet.add(fieldName);
    }
  }

  const coverage = matchedTokenCount / parsed.tokens.length;
  const score = round(tokenScore * (0.5 + 0.5 * coverage));

  // Headline kind: full-field equality and phrase evidence are categorical
  // boosts; otherwise use the heaviest evidence (priority breaks exact ties).
  let matchType = 'typo';
  if (reasons.some((reason) => reason.kind === 'exact_field')) {
    matchType = 'exact_field';
  } else if (reasons.some((reason) => reason.kind === 'phrase')) {
    matchType = 'phrase';
  } else {
    let bestReason = null;
    for (const reason of reasons) {
      if (!bestReason
        || reason.weight > bestReason.weight
        || (reason.weight === bestReason.weight
          && MATCH_KIND_PRIORITY[reason.kind] > MATCH_KIND_PRIORITY[bestReason.kind])) {
        bestReason = reason;
      }
    }
    if (bestReason) matchType = bestReason.kind;
  }

  const matchedFields = [...matchedFieldSet].sort(
    (a, b) => UNIVERSAL_SEARCH_FIELD_WEIGHTS[b] - UNIVERSAL_SEARCH_FIELD_WEIGHTS[a] || compareStrings(a, b),
  );

  return {
    score,
    matchType,
    coverage: round(coverage),
    matchedTokenCount,
    queryTokenCount: parsed.tokens.length,
    matchedFields,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Snippets and highlights (offsets are JS UTF-16 code units in the returned text)
// ---------------------------------------------------------------------------

function fieldTokenHits(field, parsed, queryVariantsByToken) {
  if (!field) return [];
  const hits = [];
  for (const docToken of field.tokens) {
    let bestQuality = 0;
    for (const queryToken of parsed.tokens) {
      const candidate = bestDocTokenMatch(queryVariantsByToken.get(queryToken), docToken);
      if (candidate && candidate.quality > bestQuality) bestQuality = candidate.quality;
    }
    if (bestQuality > 0) {
      hits.push({ start: docToken.start, end: docToken.end, term: docToken.norm });
    }
  }
  return hits;
}

function pickSnippetField(entry, hitsByField) {
  const names = Object.keys(entry.fields);
  const nonPrimary = names.filter((name) => name !== 'title' && name !== 'id' && (hitsByField.get(name) ?? []).length > 0);
  if (nonPrimary.length) {
    nonPrimary.sort(
      (a, b) => UNIVERSAL_SEARCH_FIELD_WEIGHTS[b] - UNIVERSAL_SEARCH_FIELD_WEIGHTS[a] || compareStrings(a, b),
    );
    return nonPrimary[0];
  }
  if ((hitsByField.get('title') ?? []).length > 0) return 'title';
  if ((hitsByField.get('id') ?? []).length > 0) return 'id';
  return names.find((name) => entry.fields[name] && entry.fields[name].text) ?? 'title';
}

function buildSnippet(fieldName, field, hits) {
  const text = field.text;
  if (!text) return { field: fieldName, text: '', highlights: [], truncatedStart: false, truncatedEnd: false };
  const max = UNIVERSAL_SEARCH_DEFAULTS.snippetChars;
  let start = 0;
  let end = Math.min(text.length, max);
  const anchor = hits[0] ?? null;
  if (anchor) {
    start = Math.max(0, anchor.start - 48);
    end = Math.min(text.length, start + max);
    if (end - start < max) start = Math.max(0, end - max);
    if (start > 0) {
      const space = text.indexOf(' ', start);
      if (space !== -1 && space < anchor.start) start = space + 1;
    }
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end);
      if (space > anchor.end) end = space;
    }
  }
  const prefixTruncated = start > 0;
  const suffixTruncated = end < text.length;
  const prefix = prefixTruncated ? '… ' : '';
  const suffix = suffixTruncated ? ' …' : '';
  const snippetText = `${prefix}${text.slice(start, end)}${suffix}`;
  const shift = prefix.length - start;
  const highlights = [];
  for (const hit of hits) {
    if (hit.start < start || hit.end > end) continue;
    const hlStart = hit.start + shift;
    const hlEnd = hit.end + shift;
    if (hlStart < 0 || hlEnd > snippetText.length) continue;
    highlights.push({ start: hlStart, end: hlEnd, term: hit.term });
  }
  return {
    field: fieldName,
    text: snippetText,
    highlights,
    truncatedStart: prefixTruncated,
    truncatedEnd: suffixTruncated,
  };
}

function buildResultItem(entry, match, parsed, queryVariantsByToken, rank) {
  const hitsByField = new Map();
  for (const name of Object.keys(entry.fields)) {
    hitsByField.set(name, fieldTokenHits(entry.fields[name], parsed, queryVariantsByToken));
  }
  const snippetField = pickSnippetField(entry, hitsByField);
  const snippet = buildSnippet(snippetField, entry.fields[snippetField], hitsByField.get(snippetField) ?? []);
  const titleHighlights = (hitsByField.get('title') ?? []).map((hit) => ({ ...hit }));

  const item = {
    rank,
    id: entry.id,
    category: entry.category,
    type: entry.type,
    title: entry.title,
    workspaceId: entry.workspaceId,
    projectId: entry.projectId ?? null,
    score: match.score,
    matchType: match.matchType,
    coverage: match.coverage,
    matchedTokenCount: match.matchedTokenCount,
    queryTokenCount: match.queryTokenCount,
    matchedFields: match.matchedFields,
    reasons: match.reasons,
    snippet,
    highlights: titleHighlights,
    tags: entry.tags,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  for (const name of ['path', 'publisher', 'mimeType', 'extension', 'model', 'scope']) {
    const field = entry.fields[name];
    if (field && field.text) item[name] = field.text;
  }
  if (entry.url) item.url = entry.url;
  return item;
}

// ---------------------------------------------------------------------------
// Suggestions (authorized vocabulary only)
// ---------------------------------------------------------------------------

function suggestionQuality(token, candidate) {
  if (token === candidate) return 0;
  if (articleStem(token) === articleStem(candidate) && token.length >= 4 && candidate.length >= 4) return 0.02;
  if (candidate.startsWith(token) || token.startsWith(candidate)) {
    if (Math.min(token.length, candidate.length) >= 2) return 0.1;
  }
  if (token.length >= 4 && candidate.length >= 4) {
    const maxDistance = token.length <= 6 ? 1 : 2;
    if (Math.abs(token.length - candidate.length) <= maxDistance) {
      const distance = damerauLevenshtein(token, candidate, maxDistance);
      if (distance <= maxDistance) return 0.5 + distance * 0.1;
    }
  }
  return null;
}

function buildSuggestions(parsed, vocabulary) {
  if (parsed.tokens.length === 0) return [];
  const vocab = Array.isArray(vocabulary) ? vocabulary : [];
  const vocabSet = new Set(vocab);
  const suggestions = [];
  for (const token of parsed.tokens) {
    if (vocabSet.has(token)) continue;
    const candidates = [];
    for (const candidate of vocab) {
      if (candidate.length < 2) continue;
      const quality = suggestionQuality(token, candidate);
      if (quality !== null) candidates.push({ term: candidate, quality });
    }
    candidates.sort((a, b) => a.quality - b.quality || compareStrings(a.term, b.term));
    const chosen = [];
    const seen = new Set();
    for (const candidate of candidates) {
      if (seen.has(candidate.term)) continue;
      seen.add(candidate.term);
      chosen.push(candidate.term);
      if (chosen.length >= 3) break;
    }
    if (chosen.length) suggestions.push({ term: token, suggestions: chosen });
  }
  return suggestions;
}

// ---------------------------------------------------------------------------
// Search options / filters
// ---------------------------------------------------------------------------

const FILTER_KEYS = new Set([
  'categories', 'category', 'types', 'type', 'projectIds', 'projectId', 'tags', 'tag', 'updatedWithinDays', 'recentDays',
]);

const SEARCH_OPTION_KEYS = new Set([
  ...FILTER_KEYS,
  'filters', 'limit', 'offset', 'sort', 'now', 'clock', 'user', 'userId', 'workspaceId',
]);

function pickFilterValue(options, filtersSource, names) {
  const top = names.filter((name) => options[name] !== undefined);
  const nested = names.filter((name) => filtersSource[name] !== undefined);
  if (top.length > 1 || nested.length > 1) {
    fail('universalSearch/invalid-filter', `use only one of ${names.join(' / ')}`);
  }
  if (top.length && nested.length) {
    fail('universalSearch/invalid-filter', `specify ${names.join(' / ')} either at top level or in filters, not both`);
  }
  if (top.length) return options[top[0]];
  if (nested.length) return filtersSource[nested[0]];
  return undefined;
}

function normalizeSearchConfig(options) {
  assertKnownKeys(options, SEARCH_OPTION_KEYS, 'search option');
  let filtersSource = {};
  if (options.filters !== undefined) {
    if (!isRecord(options.filters)) fail('universalSearch/invalid-filter', 'filters must be an object');
    assertKnownKeys(options.filters, FILTER_KEYS, 'filter');
    filtersSource = options.filters;
  }

  const rawCategories = pickFilterValue(options, filtersSource, ['categories', 'category']);
  const categories = [];
  for (const value of listValue(rawCategories, 'categories')) {
    const category = normalizeCategoryValue(value);
    if (!category) fail('universalSearch/invalid-category', `unsupported category: ${value}`);
    if (!categories.includes(category)) categories.push(category);
  }
  categories.sort((a, b) => CATEGORY_INDEX[a] - CATEGORY_INDEX[b]);

  const rawTypes = pickFilterValue(options, filtersSource, ['types', 'type']);
  const types = [...new Set(listValue(rawTypes, 'types').map((value) => value.trim().toLowerCase()).filter(Boolean))].sort(compareStrings);

  const rawProjectIds = pickFilterValue(options, filtersSource, ['projectIds', 'projectId']);
  const projectIds = [...new Set(listValue(rawProjectIds, 'projectIds').map((value) => value.trim()).filter(Boolean))].sort(compareStrings);

  const rawTags = pickFilterValue(options, filtersSource, ['tags', 'tag']);
  const tags = [...new Set(listValue(rawTags, 'tags').map((value) => normalizeSearchText(value)).filter(Boolean))].sort(compareStrings);

  const rawUpdated = pickFilterValue(options, filtersSource, ['updatedWithinDays', 'recentDays']);
  let updatedWithinDays = null;
  if (rawUpdated !== undefined && rawUpdated !== null) {
    if (rawUpdated === '') fail('universalSearch/invalid-filter', 'updatedWithinDays must be an integer between 1 and 3650');
    const number = typeof rawUpdated === 'number' ? rawUpdated : Number(rawUpdated);
    if (!Number.isInteger(number) || number < 1 || number > UNIVERSAL_SEARCH_DEFAULTS.maxUpdatedWithinDays) {
      fail('universalSearch/invalid-filter', 'updatedWithinDays must be an integer between 1 and 3650');
    }
    updatedWithinDays = number;
  }

  const limit = options.limit === undefined ? UNIVERSAL_SEARCH_DEFAULTS.limit : options.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > UNIVERSAL_SEARCH_DEFAULTS.maxLimit) {
    fail('universalSearch/invalid-limit', `limit must be an integer between 1 and ${UNIVERSAL_SEARCH_DEFAULTS.maxLimit}`);
  }
  const offset = options.offset === undefined ? 0 : options.offset;
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
    fail('universalSearch/invalid-offset', 'offset must be a non-negative integer');
  }
  const sort = options.sort === undefined ? 'relevance' : options.sort;
  if (!UNIVERSAL_SEARCH_SORTS.includes(sort)) {
    fail('universalSearch/invalid-sort', `sort must be one of ${UNIVERSAL_SEARCH_SORTS.join(', ')}`);
  }

  return {
    filters: { categories, types, projectIds, tags, updatedWithinDays },
    limit,
    offset,
    sort,
  };
}

function readSearchIdentity(options) {
  let userId = null;
  if (options.user !== undefined) {
    userId = userIdFrom(options.user);
    if (!userId) fail('universalSearch/invalid-user', 'user must identify one user');
  }
  if (options.userId !== undefined) {
    const explicit = userIdFrom(options.userId);
    if (!explicit) fail('universalSearch/invalid-user', 'userId must be a non-empty string');
    if (userId && userId !== explicit) fail('universalSearch/invalid-user', 'user and userId disagree');
    userId = explicit;
  }
  let workspaceId = null;
  if (options.workspaceId !== undefined) {
    if (typeof options.workspaceId !== 'string' || !options.workspaceId.trim()) {
      fail('universalSearch/invalid-workspace', 'workspaceId must be a non-empty string');
    }
    workspaceId = options.workspaceId.trim();
  }
  return { userId, workspaceId };
}

function entryMatchesFilters(entry, filters, nowMs) {
  if (filters.categories.length && !filters.categories.includes(entry.category)) return false;
  if (filters.types.length && !filters.types.includes(entry.type)) return false;
  if (filters.projectIds.length && (entry.projectId === null || !filters.projectIds.includes(entry.projectId))) return false;
  if (filters.tags.length && !filters.tags.some((tag) => entry.tagKeys.includes(tag))) return false;
  if (filters.updatedWithinDays !== null) {
    const threshold = nowMs - filters.updatedWithinDays * 86400000;
    if (entry.updatedMs === null || entry.updatedMs < threshold) return false;
  }
  return true;
}

function compareTimestampDesc(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function compareMatches(a, b, sort) {
  if (sort === 'recent') {
    return compareTimestampDesc(a.entry.updatedMs, b.entry.updatedMs)
      || b.match.score - a.match.score
      || CATEGORY_INDEX[a.entry.category] - CATEGORY_INDEX[b.entry.category]
      || compareStrings(a.entry.id, b.entry.id)
      || compareStrings(a.entry.type, b.entry.type);
  }
  return b.match.score - a.match.score
    || compareTimestampDesc(a.entry.updatedMs, b.entry.updatedMs)
    || CATEGORY_INDEX[a.entry.category] - CATEGORY_INDEX[b.entry.category]
    || compareStrings(a.entry.id, b.entry.id)
    || compareStrings(a.entry.type, b.entry.type);
}

function withDigest(core) {
  return deepFreeze({ ...core, digest: sha256(stableStringify(core)) });
}

function emptyResultCore({ parsed, workspaceId, userId, denied, config, generatedAt, suggestions = [] }) {
  return {
    schema: UNIVERSAL_SEARCH_SCHEMA,
    version: UNIVERSAL_SEARCH_VERSION,
    query: parsed.query,
    normalizedQuery: parsed.normalized,
    queryTruncated: parsed.truncated,
    workspaceId,
    userId,
    denied,
    filters: config.filters,
    sort: config.sort,
    limit: config.limit,
    offset: config.offset,
    total: 0,
    returned: 0,
    hasMore: false,
    categoryCounts: zeroCategoryCounts(),
    groups: [],
    results: [],
    suggestions,
    empty: true,
    generatedAt,
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 * Search an index built for one workspace/user. Pure and deterministic. If the
 * caller supplies a principal that differs from the index principal the call
 * fails closed with an empty, denied result (no counts, vocabulary or results).
 */
export function searchUniversalSearch(index, query, options = {}) {
  assertIndex(index);
  if (!isRecord(options)) fail('universalSearch/invalid-options', 'search options must be an object');

  if (query !== undefined && query !== null && typeof query !== 'string') {
    fail('universalSearch/invalid-query', 'query must be a string');
  }
  const config = normalizeSearchConfig(options);
  const identity = readSearchIdentity(options);

  const searchNow = resolveInjectedNow(options.clock, options.now);
  const fallbackNow = index.builtAt !== null && index.builtAt !== undefined
    ? { ms: Date.parse(index.builtAt), iso: index.builtAt }
    : null;
  const nowInfo = searchNow ?? fallbackNow;
  const generatedAt = nowInfo ? nowInfo.iso : null;

  if (config.filters.updatedWithinDays !== null && nowInfo === null) {
    fail('universalSearch/missing-clock', 'updatedWithinDays needs an injected now/clock (or an index built with one)');
  }

  const parsed = parseQuery(query ?? '');

  const denied = (identity.userId !== null && identity.userId !== index.principal.userId)
    || (identity.workspaceId !== null && identity.workspaceId !== index.principal.workspaceId);
  if (denied) {
    const deniedUserId = identity.userId ?? index.principal.userId;
    const deniedWorkspaceId = identity.workspaceId ?? index.principal.workspaceId;
    return withDigest(emptyResultCore({
      parsed,
      workspaceId: deniedWorkspaceId,
      userId: deniedUserId,
      denied: true,
      config,
      generatedAt,
      suggestions: [],
    }));
  }

  if (parsed.tokens.length === 0) {
    return withDigest(emptyResultCore({
      parsed,
      workspaceId: index.principal.workspaceId,
      userId: index.principal.userId,
      denied: false,
      config,
      generatedAt,
      suggestions: [],
    }));
  }

  const queryVariantsByToken = new Map(parsed.tokens.map((token) => [token, queryTokenVariants(token)]));
  const categoryCounts = zeroCategoryCounts();
  const matched = [];

  for (const entry of index.entries) {
    if (!entryMatchesFilters(entry, config.filters, nowInfo ? nowInfo.ms : 0)) continue;
    const match = matchEntry(entry, parsed, queryVariantsByToken);
    if (!match) continue;
    categoryCounts[entry.category] += 1;
    matched.push({ entry, match });
  }

  matched.sort((a, b) => compareMatches(a, b, config.sort));

  const total = matched.length;
  const page = matched.slice(config.offset, config.offset + config.limit);
  const results = page.map(({ entry, match }, indexOnPage) => buildResultItem(
    entry,
    match,
    parsed,
    queryVariantsByToken,
    config.offset + indexOnPage + 1,
  ));

  const groups = [];
  const groupByCategory = new Map();
  for (const result of results) {
    let group = groupByCategory.get(result.category);
    if (!group) {
      group = {
        key: result.category,
        labels: { ...UNIVERSAL_SEARCH_CATEGORY_LABELS[result.category] },
        count: 0,
        total: categoryCounts[result.category],
        results: [],
      };
      groupByCategory.set(result.category, group);
      groups.push(group);
    }
    group.count += 1;
    group.results.push(result);
  }

  const suggestions = buildSuggestions(parsed, index.vocabulary);

  const core = {
    schema: UNIVERSAL_SEARCH_SCHEMA,
    version: UNIVERSAL_SEARCH_VERSION,
    query: parsed.query,
    normalizedQuery: parsed.normalized,
    queryTruncated: parsed.truncated,
    workspaceId: index.principal.workspaceId,
    userId: index.principal.userId,
    denied: false,
    filters: config.filters,
    sort: config.sort,
    limit: config.limit,
    offset: config.offset,
    total,
    returned: results.length,
    hasMore: config.offset + results.length < total,
    categoryCounts,
    groups,
    results,
    suggestions,
    empty: total === 0,
    generatedAt,
  };
  return withDigest(core);
}

// ---------------------------------------------------------------------------
// One-shot convenience: authorize+index, then search
// ---------------------------------------------------------------------------

/**
 * One-shot convenience around buildUniversalSearchIndex + searchUniversalSearch.
 * The optional clock is resolved once and reused for both phases so a single
 * call is deterministic. Search-only options are passed through unchanged.
 */
export function universalSearch(input = {}) {
  if (!isRecord(input)) fail('universalSearch/invalid-options', 'universalSearch input must be an object');
  const {
    records, workspaceId, user, userId, workspaceMembers, workspaceMemberIds,
    query, now, clock, ...searchOptions
  } = input;

  if (clock !== undefined && now !== undefined) {
    fail('universalSearch/invalid-clock', 'supply either clock or now, not both');
  }
  let fixedNow = now;
  if (clock !== undefined) {
    if (typeof clock !== 'function') fail('universalSearch/invalid-clock', 'clock must be a function');
    try {
      fixedNow = clock();
    } catch {
      fail('universalSearch/invalid-clock', 'clock threw while resolving the current time');
    }
    if (instantMs(fixedNow) === null) fail('universalSearch/invalid-clock', 'clock did not resolve to a valid instant');
  }

  const index = buildUniversalSearchIndex({
    records,
    workspaceId,
    user,
    userId,
    workspaceMembers,
    workspaceMemberIds,
    now: fixedNow,
  });
  return searchUniversalSearch(index, query, {
    ...searchOptions,
    ...(fixedNow !== undefined ? { now: fixedNow } : {}),
  });
}

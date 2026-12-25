/**
 * V7.1 P0-05 — pure deterministic server-side integration queue core.
 *
 * This module is the state machine and validation layer for a per-target-branch
 * integration queue. It owns:
 *   - canonical repository, target-branch, changed-path and shared-resource keys;
 *   - candidate enqueueing with base commit, changed files and declared resources;
 *   - one writer lease per target branch with a monotonic ownership token,
 *     heartbeat, expiry and fail-closed stale-writer rejection;
 *   - exclusive shared-resource holders (migration prefix, generated file,
 *     binary, port, deployment target) with auditable release/requeue;
 *   - a disposable integration-workspace simulation driven entirely by injected
 *     operations, exact candidate/base/integrated-commit validation, combined
 *     checks and structured conflict diagnostics with owner/repair choices;
 *   - requeue + rebase + full revalidation when the target base drifts.
 *
 * Purity contract:
 *   - no filesystem, git, network, process, timer, randomness or wall-clock access;
 *   - every state transition receives an explicit `now` (ISO string, Date or epoch
 *     milliseconds); there is no implicit clock fallback;
 *   - IDs are caller supplied or deterministic content hashes (no UUIDs);
 *   - inputs and previously returned states are never mutated; results are deeply
 *     frozen; identical inputs always produce byte-identical state;
 *   - workspace/rebase/merge/check effects are injected `operations` and are
 *     validated by the core before any target-base change is accepted.
 *
 * Honesty contract:
 *   - this is a pure core with NO runtime, route, scheduler or database wiring;
 *   - no git command, workspace, merge, rebase, push or check is executed here.
 *     The injected operations are a contract the future runtime must implement;
 *   - the core never force-pushes, never rewinds a base to a previously observed
 *     commit and never accepts a merge produced on a base other than the exact
 *     current base SHA (owner edits on the target are preserved);
 *   - checks pass only when their result echoes the exact current candidate SHA,
 *     exact current base SHA and exact integrated commit SHA, and every returned
 *     check (plus every caller-required check) passed;
 *   - conflict diagnostics contain safe owner/repair choices only; the core does
 *     not silently resolve, overwrite or roll back anything.
 */

import { createHash } from 'node:crypto';

export const INTEGRATION_QUEUE_SCHEMA = 'shall.integrationQueue.state.v1';
export const INTEGRATION_QUEUE_TARGET_SCHEMA = 'shall.integrationQueue.queue.v1';
export const INTEGRATION_QUEUE_CANDIDATE_SCHEMA = 'shall.integrationQueue.candidate.v1';
export const INTEGRATION_QUEUE_VERSION = 1;

export const INTEGRATION_CANDIDATE_STATUSES = Object.freeze([
  'queued', 'integrating', 'integrated', 'conflict', 'rejected',
]);

export const RESOURCE_KINDS = Object.freeze([
  'migration_prefix', 'generated_file', 'binary', 'port', 'deployment_target',
]);

export const CASE_INSENSITIVE_REPOSITORY_HOSTS = Object.freeze([
  'github.com', 'gitlab.com', 'bitbucket.org',
]);

export const INTEGRATION_RESOLUTION_CHOICES = Object.freeze([
  Object.freeze({
    id: 'owner_repair_and_requeue',
    action: 'requeue_candidate',
    owner: true,
    description: 'Owner or worker repairs the candidate and requeues it; a fresh rebase and combined checks run before any integration.',
  }),
  Object.freeze({
    id: 'reject_candidate',
    action: 'reject_candidate',
    owner: true,
    description: 'Reject the candidate; the target branch and owner edits are left unchanged.',
  }),
  Object.freeze({
    id: 'leave_blocked',
    action: 'none',
    owner: true,
    description: 'Leave the candidate blocked for owner review; nothing is integrated and no base change is made.',
  }),
]);

export const REQUIRED_INTEGRATION_OPERATIONS = Object.freeze([
  'createWorkspace', 'rebaseCandidate', 'mergeCandidate', 'runCombinedChecks', 'disposeWorkspace',
]);

export class IntegrationQueueError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'IntegrationQueueError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Basic helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const MAX_TEXT = 500;
const MAX_PATH = 4096;
const MAX_FILES = 10_000;
const MAX_RESOURCES = 512;
const MAX_CONFLICTS = 500;

function fail(code, message, details = {}) {
  throw new IntegrationQueueError(code, message, details);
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
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function sanitizeJsonValue(value, depth = 0) {
  if (depth > 5) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeJsonValue(item, depth + 1));
  if (isRecord(value)) {
    const out = {};
    for (const key of Object.keys(value).sort(cmp).slice(0, 100)) {
      const item = value[key];
      if (item === undefined || typeof item === 'function') continue;
      out[key] = sanitizeJsonValue(item, depth + 1);
    }
    return out;
  }
  return null;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort(cmp);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function parseTime(value, field, code) {
  let ms = null;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (value instanceof Date && Number.isFinite(value.getTime())) ms = value.getTime();
  else if (typeof value === 'string' && value.trim()) ms = Date.parse(value);
  if (ms === null || !Number.isFinite(ms)) {
    fail(code, `${field} must be an ISO-8601 timestamp, Date or epoch milliseconds`);
  }
  if (!Number.isFinite(new Date(ms).getTime())) fail(code, `${field} is outside the supported date range`);
  return ms;
}

function requireNow(value) {
  if (value === undefined || value === null) {
    fail('integration_queue/missing_clock', 'now is required; this module has no wall-clock fallback');
  }
  return parseTime(value, 'now', 'integration_queue/invalid_clock');
}

const iso = (ms) => new Date(ms).toISOString();

function textValue(value, field, { required = false, max = MAX_TEXT } = {}) {
  if (value === undefined || value === null) {
    if (required) fail('integration_queue/invalid_input', `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') fail('integration_queue/invalid_input', `${field} must be a string`);
  const trimmed = value.trim();
  if (required && !trimmed) fail('integration_queue/invalid_input', `${field} is required`);
  if (trimmed.length > max) fail('integration_queue/invalid_input', `${field} exceeds ${max} characters`);
  return trimmed || null;
}

function requirePositiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail('integration_queue/invalid_input', `${field} must be a positive integer`);
  }
  return value;
}

function normalizeWriterId(value) {
  const id = textValue(value, 'writerId', { required: true, max: 200 });
  if (/[\u0000-\u001f\u007f]/.test(id)) fail('integration_queue/invalid_input', 'writerId must not contain control characters');
  return id;
}

function normalizeCandidateId(value) {
  if (typeof value !== 'string') fail('integration_queue/invalid_input', 'candidateId must be a string');
  const id = value.trim();
  if (!id || id.length > 200 || /[\s\u0000-\u001f\u007f]/.test(id)) {
    fail('integration_queue/invalid_input', 'candidateId must be 1-200 non-whitespace characters without control characters');
  }
  return id;
}

function normalizeToken(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    fail('integration_queue/invalid_input', 'token must be a positive integer ownership token');
  }
  return value;
}

function normalizeLeaseMs(value, field = 'leaseMs') {
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail('integration_queue/invalid_input', `${field} must be a positive integer number of milliseconds`);
  }
  return value;
}

function normalizeSha(value, field = 'sha') {
  if (typeof value !== 'string') {
    fail('integration_queue/invalid_sha', `${field} must be a full hexadecimal commit id (40 or 64 characters)`);
  }
  const sha = value.trim().toLowerCase();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
    fail('integration_queue/invalid_sha', `${field} must be a full hexadecimal commit id (40 or 64 characters)`);
  }
  return sha;
}

function normalizeAuthor(raw) {
  if (typeof raw === 'string') {
    const id = textValue(raw, 'author', { required: true, max: 200 });
    return { id, name: null };
  }
  if (isRecord(raw)) {
    const explicitId = textValue(raw.id, 'author.id', { max: 200 });
    const name = textValue(raw.name ?? raw.displayName, 'author.name', { max: 200 });
    const id = explicitId ?? name;
    if (!id) fail('integration_queue/invalid_input', 'author.id (or author.name) is required');
    return { id, name: name ?? null };
  }
  fail('integration_queue/invalid_input', 'author must be a non-empty id string or an object with id');
}

// ---------------------------------------------------------------------------
// Canonical repository / branch / path / resource keys
// ---------------------------------------------------------------------------

function normalizeScriptedText(value) {
  return typeof value === 'string' ? value.normalize('NFC') : value;
}

function normalizeRelativeRepoParts(path, code = 'integration_queue/invalid_repository') {
  const text = normalizeScriptedText(String(path).replace(/\\/g, '/'));
  if (/[\u0000-\u001f\u007f]/.test(text)) fail(code, 'repository path must not contain control characters');
  const segments = [];
  for (const part of text.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) fail(code, 'repository path must not escape its root');
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  if (segments.length === 0) fail(code, 'repository must not be empty');
  return segments.join('/');
}

function normalizeAbsoluteFsPath(input, code = 'integration_queue/invalid_repository') {
  let text = normalizeScriptedText(String(input).replace(/\\/g, '/'));
  if (/[\u0000-\u001f\u007f]/.test(text)) fail(code, 'repository path must not contain control characters');
  let prefix = '';
  if (/^[A-Za-z]:\//.test(text)) {
    prefix = `${text[0].toLowerCase()}:/`;
    text = text.slice(3);
  } else if (text.startsWith('/')) {
    prefix = '/';
    text = text.replace(/^\/+/, '');
  } else {
    fail(code, 'absolute repository path expected');
  }
  const segments = [];
  for (const part of text.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) fail(code, 'repository path must not escape its root');
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.length === 0 ? prefix : `${prefix}${segments.join('/')}`;
}

function stripGitSuffix(path) {
  return path.replace(/\.git$/i, '');
}

function decodeUrlPath(pathname, code) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    fail(code, 'repository URL contains invalid percent encoding');
  }
}

/**
 * Canonical repository identity. Accepted spellings include https/http/ssh/git
 * URLs, scp-style `git@host:owner/repo.git`, `host/owner/repo`, `owner/repo`
 * shorthand, absolute local paths and `file://` URLs.
 *
 * Host names are lower-cased. Repository path case is preserved for generic
 * hosts (git paths may be case-sensitive) and folded for well-known
 * case-insensitive hosts. A trailing `.git` is removed for remote spellings;
 * local filesystem paths are kept verbatim (lexically normalised only) because
 * they identify a real directory.
 */
export function normalizeRepository(value) {
  if (typeof value !== 'string') fail('integration_queue/invalid_repository', 'repository must be a string');
  let raw = value.trim();
  if (!raw) fail('integration_queue/invalid_repository', 'repository is required');
  if (raw.length > MAX_PATH) fail('integration_queue/invalid_repository', 'repository is too long');
  if (/[\u0000-\u001f\u007f]/.test(raw)) fail('integration_queue/invalid_repository', 'repository must not contain control characters');
  if (raw.includes('?') || raw.includes('#')) fail('integration_queue/invalid_repository', 'repository must not contain a query or fragment');

  if (/^file:\/\//i.test(raw)) {
    let url;
    try { url = new URL(raw); } catch { fail('integration_queue/invalid_repository', 'invalid file repository URL'); }
    if (url.hostname && url.hostname.toLowerCase() !== 'localhost') {
      fail('integration_queue/invalid_repository', 'file repository URL host must be empty or localhost');
    }
    if (url.search || url.hash) fail('integration_queue/invalid_repository', 'repository must not contain a query or fragment');
    return normalizeAbsoluteFsPath(decodeUrlPath(url.pathname, 'integration_queue/invalid_repository'));
  }

  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) {
    let url;
    try { url = new URL(raw); } catch { fail('integration_queue/invalid_repository', 'invalid repository URL'); }
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) {
      fail('integration_queue/invalid_repository', `unsupported repository URL scheme: ${url.protocol}`);
    }
    if (url.password) fail('integration_queue/invalid_repository', 'repository URL must not embed a password');
    if (!url.hostname) fail('integration_queue/invalid_repository', 'repository URL is missing a host');
    if (url.search || url.hash) fail('integration_queue/invalid_repository', 'repository must not contain a query or fragment');
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    let path = normalizeRelativeRepoParts(decodeUrlPath(url.pathname, 'integration_queue/invalid_repository'));
    path = stripGitSuffix(path);
    if (!path) fail('integration_queue/invalid_repository', 'repository URL is missing a repository path');
    if (CASE_INSENSITIVE_REPOSITORY_HOSTS.includes(host)) path = path.toLowerCase();
    const port = url.port ? `:${url.port}` : '';
    return `${host}${port}/${path}`;
  }

  const isWindowsDrive = /^[A-Za-z]:[\\/]/.test(raw);
  const scp = /^(?:([^@\s/:]+)@)?([A-Za-z0-9][A-Za-z0-9.-]*):(.+)$/.exec(raw);
  if (!isWindowsDrive && scp && (raw.includes('@') || scp[2].includes('.') || scp[2] === 'localhost')) {
    const host = scp[2].toLowerCase().replace(/\.$/, '');
    let path = normalizeRelativeRepoParts(scp[3]);
    path = stripGitSuffix(path);
    if (!path) fail('integration_queue/invalid_repository', 'repository is missing a repository path');
    if (CASE_INSENSITIVE_REPOSITORY_HOSTS.includes(host)) path = path.toLowerCase();
    return `${host}/${path}`;
  }

  const local = raw.replace(/\\/g, '/');
  if (local.startsWith('/') || /^[A-Za-z]:\//.test(local)) return normalizeAbsoluteFsPath(local);

  const normalized = normalizeRelativeRepoParts(local);
  const parts = normalized.split('/');
  if (parts.length >= 3 && (parts[0].includes('.') || parts[0] === 'localhost')) {
    const host = parts[0].toLowerCase();
    let rest = stripGitSuffix(parts.slice(1).join('/'));
    if (!rest) fail('integration_queue/invalid_repository', 'repository is missing a repository path');
    if (CASE_INSENSITIVE_REPOSITORY_HOSTS.includes(host)) rest = rest.toLowerCase();
    return `${host}/${rest}`;
  }
  return stripGitSuffix(normalized);
}

/**
 * Canonical target branch (short local branch name). Accepts `main` or
 * `refs/heads/main`; other ref namespaces are rejected.
 */
export function normalizeTargetBranch(value) {
  if (typeof value !== 'string') fail('integration_queue/invalid_branch', 'targetBranch must be a string');
  let branch = value.trim();
  if (branch.startsWith('refs/heads/')) branch = branch.slice('refs/heads/'.length);
  else if (branch.startsWith('refs/')) {
    fail('integration_queue/invalid_branch', 'only local target branches (refs/heads/...) are supported');
  }
  if (!branch) fail('integration_queue/invalid_branch', 'targetBranch is required');
  if (branch.length > 255) fail('integration_queue/invalid_branch', 'targetBranch is too long');
  if (branch === '@' || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/')
    || branch.endsWith('.') || branch.endsWith('.lock')) {
    fail('integration_queue/invalid_branch', 'invalid target branch name');
  }
  if (branch.includes('..') || branch.includes('//') || branch.includes('@{')) {
    fail('integration_queue/invalid_branch', 'invalid target branch name');
  }
  if (/[\s\u0000-\u001f\u007f~^:?*\[\\]/.test(branch)) {
    fail('integration_queue/invalid_branch', 'target branch contains a character git does not allow');
  }
  for (const part of branch.split('/')) {
    if (!part || part.startsWith('.') || part.endsWith('.lock') || part === '@') {
      fail('integration_queue/invalid_branch', 'invalid target branch component');
    }
  }
  return branch;
}

/**
 * Canonical repository-relative path for changed files and generated/resource
 * paths. Backslashes become `/`, `.`/`..` are collapsed lexically without
 * escaping the repository root, repeated slashes are collapsed, Unicode is NFC
 * and `.git` metadata is rejected. Case is preserved (git paths are
 * case-sensitive).
 */
export function normalizeRepoPath(value) {
  if (typeof value !== 'string') fail('integration_queue/invalid_path', 'path must be a string');
  let raw = value;
  if (!raw) fail('integration_queue/invalid_path', 'path must be non-empty');
  if (raw.length > MAX_PATH) fail('integration_queue/invalid_path', 'path is too long');
  if (raw !== raw.trim()) fail('integration_queue/invalid_path', 'path must not have leading or trailing whitespace');
  if (/[\u0000-\u001f\u007f]/.test(raw)) fail('integration_queue/invalid_path', 'path must not contain control characters');
  raw = raw.normalize('NFC').replace(/\\/g, '/');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    fail('integration_queue/invalid_path', 'path must be repository-relative');
  }
  const segments = [];
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) fail('integration_queue/invalid_path', 'path must not escape the repository root');
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  if (segments.length === 0) fail('integration_queue/invalid_path', 'path must identify a file');
  if (segments.some((part) => part.toLowerCase() === '.git')) {
    fail('integration_queue/invalid_path', 'path must not reference .git metadata');
  }
  return segments.join('/');
}

export function normalizeChangedFiles(list) {
  if (!Array.isArray(list)) fail('integration_queue/invalid_input', 'changedFiles must be an array of repository-relative paths');
  if (list.length === 0) fail('integration_queue/invalid_input', 'changedFiles must contain at least one path');
  if (list.length > MAX_FILES) fail('integration_queue/invalid_input', `changedFiles exceeds ${MAX_FILES} entries`);
  const unique = new Set();
  for (const item of list) unique.add(normalizeRepoPath(item));
  return Object.freeze([...unique].sort(cmp));
}

const RESOURCE_KIND_ALIASES = new Map([
  ['migration_prefix', 'migration_prefix'],
  ['migration', 'migration_prefix'],
  ['migrations', 'migration_prefix'],
  ['generated_file', 'generated_file'],
  ['generated', 'generated_file'],
  ['generated_files', 'generated_file'],
  ['binary', 'binary'],
  ['binaries', 'binary'],
  ['binary_asset', 'binary'],
  ['port', 'port'],
  ['ports', 'port'],
  ['deployment_target', 'deployment_target'],
  ['deployment', 'deployment_target'],
  ['deploy_target', 'deployment_target'],
]);

function canonicalResourceKind(kind) {
  if (typeof kind !== 'string') fail('integration_queue/invalid_resource', 'resource kind must be a string');
  const canonical = RESOURCE_KIND_ALIASES.get(kind.trim().toLowerCase());
  if (!canonical) {
    fail('integration_queue/invalid_resource', `unknown resource kind "${String(kind)}"; expected one of ${RESOURCE_KINDS.join(', ')}`);
  }
  return canonical;
}

function canonicalMigrationPrefix(value) {
  const raw = String(value).trim().replace(/\\/g, '/').normalize('NFC');
  if (!raw) fail('integration_queue/invalid_resource', 'migration prefix must be non-empty');
  if (/[\u0000-\u001f\u007f]/.test(raw)) fail('integration_queue/invalid_resource', 'migration prefix must not contain control characters');
  const base = raw.split('/').filter(Boolean).pop() ?? '';
  // The declared prefix is the leading digit run when present (`0007_add_users.sql`
  // and `0007` collide); otherwise a lower-cased basename is used.
  const leading = /^(\d+)(?:$|[^0-9])/.exec(base);
  if (leading) return leading[1];
  const lower = base.toLowerCase().replace(/\.(?:sql|sqlite|db)$/, '');
  if (!lower) fail('integration_queue/invalid_resource', 'migration prefix must be non-empty');
  return lower;
}

function canonicalDeploymentTarget(value) {
  const raw = String(value).trim().replace(/\\/g, '/').normalize('NFC');
  if (/[\u0000-\u001f\u007f]/.test(raw)) fail('integration_queue/invalid_resource', 'deployment target must not contain control characters');
  const segments = [];
  for (const part of raw.split('/')) {
    const clean = part.trim();
    if (!clean || clean === '.') continue;
    if (clean === '..') {
      if (segments.length === 0) fail('integration_queue/invalid_resource', 'deployment target must not escape its root');
      segments.pop();
      continue;
    }
    segments.push(clean.toLowerCase());
  }
  if (segments.length === 0) fail('integration_queue/invalid_resource', 'deployment target must be non-empty');
  return segments.join('/');
}

function canonicalBinary(value) {
  const raw = String(value).trim();
  if (!raw) fail('integration_queue/invalid_resource', 'binary resource must be a path or sha256 digest');
  const digest = /^(?:sha256:)?([0-9a-fA-F]{64})$/i.exec(raw);
  if (digest) return `sha256:${digest[1].toLowerCase()}`;
  const path = raw.startsWith('path:') ? raw.slice('path:'.length) : raw;
  return normalizeRepoPath(path);
}

/**
 * Canonical shared-resource key. Accepts a string `<kind>:<value>` or an object
 * `{kind, value}`. Aliases (migration, generated, deployment, ...) collapse to
 * the canonical kind so different spellings of the same resource collide.
 */
export function normalizeResourceKey(raw) {
  let kindRaw;
  let valueRaw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const index = trimmed.indexOf(':');
    if (index <= 0) fail('integration_queue/invalid_resource', 'resource key must be "<kind>:<value>"');
    kindRaw = trimmed.slice(0, index);
    valueRaw = trimmed.slice(index + 1);
  } else if (isRecord(raw)) {
    kindRaw = typeof raw.kind === 'string' ? raw.kind : raw.type;
    valueRaw = raw.value !== undefined ? raw.value : raw.id;
  } else {
    fail('integration_queue/invalid_resource', 'resource key must be a string or {kind, value}');
  }
  const kind = canonicalResourceKind(kindRaw);
  if (kind === 'port') {
    const number = typeof valueRaw === 'number' ? valueRaw : Number(String(valueRaw ?? '').trim());
    if (!Number.isInteger(number) || number < 1 || number > 65535) {
      fail('integration_queue/invalid_resource', 'port resource must be an integer between 1 and 65535');
    }
    return `port:${number}`;
  }
  let value;
  if (typeof valueRaw === 'string') value = valueRaw.trim();
  else if (typeof valueRaw === 'number' && Number.isFinite(valueRaw)) value = String(valueRaw);
  else value = null;
  if (!value) fail('integration_queue/invalid_resource', `resource ${kind} requires a non-empty value`);
  switch (kind) {
    case 'migration_prefix':
      return `migration_prefix:${canonicalMigrationPrefix(value)}`;
    case 'generated_file':
      return `generated_file:${normalizeRepoPath(value)}`;
    case 'binary':
      return `binary:${canonicalBinary(value)}`;
    case 'deployment_target':
      return `deployment_target:${canonicalDeploymentTarget(value)}`;
    default:
      fail('integration_queue/invalid_resource', `unknown resource kind ${kind}`);
  }
}

export function normalizeResourceKeys(list) {
  if (!Array.isArray(list)) fail('integration_queue/invalid_input', 'resourceKeys must be an array');
  if (list.length > MAX_RESOURCES) fail('integration_queue/invalid_input', `resourceKeys exceeds ${MAX_RESOURCES} entries`);
  const unique = new Set();
  for (const item of list) unique.add(normalizeResourceKey(item));
  return Object.freeze([...unique].sort(cmp));
}

function targetReference({ repository, targetBranch } = {}) {
  const repo = normalizeRepository(repository);
  const branch = normalizeTargetBranch(targetBranch);
  return { repository: repo, targetBranch: branch, key: `${repo}#${branch}` };
}

/** Canonical queue key for a repository + target branch pair. */
export function integrationTargetKey({ repository, targetBranch } = {}) {
  return targetReference({ repository, targetBranch }).key;
}

// ---------------------------------------------------------------------------
// State shape / queue lookup
// ---------------------------------------------------------------------------

function requireState(state) {
  if (!isRecord(state) || state.schema !== INTEGRATION_QUEUE_SCHEMA
    || state.version !== INTEGRATION_QUEUE_VERSION || !isRecord(state.queues)) {
    fail('integration_queue/invalid_state', 'state must be created by createIntegrationQueueState()');
  }
  return state;
}

function lookupQueue(state, repository, targetBranch) {
  const target = targetReference({ repository, targetBranch });
  return { ...target, queue: state.queues[target.key] ?? null };
}

function requireQueue(state, repository, targetBranch) {
  const looked = lookupQueue(state, repository, targetBranch);
  if (!looked.queue) {
    fail('integration_queue/queue_not_found', `no integration queue exists for ${looked.key}`);
  }
  return looked;
}

function normalizeRequiredChecks(requiredChecks) {
  if (requiredChecks === undefined || requiredChecks === null) return Object.freeze([]);
  if (!Array.isArray(requiredChecks)) fail('integration_queue/invalid_input', 'requiredChecks must be an array of check names');
  const unique = new Set();
  for (const item of requiredChecks) {
    if (typeof item !== 'string' || !item.trim()) fail('integration_queue/invalid_input', 'requiredChecks entries must be non-empty strings');
    if (item.length > 200) fail('integration_queue/invalid_input', 'required check name is too long');
    unique.add(item.trim());
  }
  return Object.freeze([...unique].sort(cmp));
}

function appendEvent(queue, type, at, data = {}) {
  queue.seq += 1;
  const event = { seq: queue.seq, type, at, ...data };
  queue.events.push(event);
  queue.updatedAt = at;
  return event;
}

function newQueue(target, at) {
  const queue = {
    schema: INTEGRATION_QUEUE_TARGET_SCHEMA,
    key: target.key,
    target: { repository: target.repository, targetBranch: target.targetBranch },
    createdAt: at,
    updatedAt: at,
    seq: 0,
    baseSha: null,
    baseGeneration: 0,
    baseHistory: [],
    nextOwnershipToken: 0,
    writerLease: null,
    candidateOrder: [],
    candidates: {},
    resourceHolders: {},
    events: [],
  };
  appendEvent(queue, 'queue_opened', at, { key: target.key, repository: target.repository, targetBranch: target.targetBranch });
  return queue;
}

function commitQueue(state, key, queue, at) {
  queue.updatedAt = at;
  return deepFreeze({ ...state, queues: { ...state.queues, [key]: queue } });
}

function resourceHolderView(queue, resourceKey, holder) {
  const holderCandidate = queue.candidates[holder.candidateId] ?? null;
  return {
    resourceKey,
    holderCandidateId: holder.candidateId,
    holderStatus: holderCandidate?.status ?? null,
    holderCandidateSha: holderCandidate?.candidateSha ?? null,
    acquiredAt: holder.acquiredAt,
    ownershipToken: holder.ownershipToken,
  };
}

function findResourceConflicts(queue, candidate) {
  const conflicts = [];
  for (const resourceKey of candidate.resourceKeys) {
    const holder = queue.resourceHolders[resourceKey];
    if (holder && holder.candidateId !== candidate.id) {
      conflicts.push(resourceHolderView(queue, resourceKey, holder));
    }
  }
  return conflicts.sort((a, b) => cmp(a.resourceKey, b.resourceKey));
}

function releaseCandidateResourcesMutable(queue, candidateId, at) {
  const released = [];
  for (const resourceKey of Object.keys(queue.resourceHolders).sort(cmp)) {
    if (queue.resourceHolders[resourceKey].candidateId === candidateId) {
      released.push(resourceKey);
      delete queue.resourceHolders[resourceKey];
    }
  }
  return released;
}

function clearLeaseCandidateSlot(queue, candidateId) {
  if (queue.writerLease && queue.writerLease.candidateId === candidateId) {
    queue.writerLease.candidateId = null;
  }
}

// ---------------------------------------------------------------------------
// Writer lease (one writer per target branch, monotonic ownership token)
// ---------------------------------------------------------------------------

function assertCurrentLease(queue, { writerId, token, nowMs }) {
  const lease = queue.writerLease;
  if (!lease) {
    fail('integration_queue/stale_writer', 'no active writer lease; acquire a new ownership token', { reason: 'no-lease' });
  }
  if (lease.token !== token) {
    fail('integration_queue/stale_writer', `ownership token ${token} is not current`, {
      reason: 'token-mismatch', currentToken: lease.token,
    });
  }
  if (lease.writerId !== writerId) {
    fail('integration_queue/stale_writer', 'writer does not own the current ownership token', { reason: 'writer-mismatch' });
  }
  if (nowMs < Date.parse(lease.lastHeartbeatAt)) {
    fail('integration_queue/clock_regression', 'now is earlier than the last lease heartbeat');
  }
  if (nowMs >= Date.parse(lease.expiresAt)) {
    fail('integration_queue/lease_expired', `ownership token ${token} expired at ${lease.expiresAt}`, {
      token, expiresAt: lease.expiresAt,
    });
  }
  return lease;
}

function leaseFromQueue(lease) {
  return {
    token: lease.token,
    writerId: lease.writerId,
    acquiredAt: lease.acquiredAt,
    lastHeartbeatAt: lease.lastHeartbeatAt,
    expiresAt: lease.expiresAt,
    leaseMs: lease.leaseMs,
    candidateId: lease.candidateId,
  };
}

function requeueIntegratingCandidateMutable(queue, candidate, { reason, at }) {
  if (candidate.status !== 'integrating') return null;
  const released = releaseCandidateResourcesMutable(queue, candidate.id, at);
  candidate.status = 'queued';
  candidate.activeAttempt = null;
  candidate.needsRebase = candidate.baseSha !== queue.baseSha;
  candidate.updatedAt = at;
  candidate.requeueCount += 1;
  candidate.lastRequeueReason = reason;
  candidate.lastRequeueAt = at;
  clearLeaseCandidateSlot(queue, candidate.id);
  appendEvent(queue, 'candidate_requeued', at, {
    candidateId: candidate.id,
    reason,
    previousBaseSha: queue.baseSha,
    baseSha: queue.baseSha,
    requeueCount: candidate.requeueCount,
    releasedResourceKeys: released,
  });
  return candidate.id;
}

function expireLeaseMutable(queue, at) {
  const lease = queue.writerLease;
  if (!lease) return { expired: false, lease: null, requeued: [] };
  const candidateId = lease.candidateId;
  queue.writerLease = null;
  const requeued = [];
  if (candidateId) {
    const candidate = queue.candidates[candidateId];
    if (candidate && candidate.status === 'integrating') {
      const id = requeueIntegratingCandidateMutable(queue, candidate, { reason: 'lease-expired', at });
      if (id) requeued.push(id);
    }
  }
  appendEvent(queue, 'writer_lease_expired', at, {
    token: lease.token,
    writerId: lease.writerId,
    expiredAt: lease.expiresAt,
    candidateId,
    requeued,
  });
  return { expired: true, lease, requeued };
}

export function createIntegrationQueueState() {
  return deepFreeze({
    schema: INTEGRATION_QUEUE_SCHEMA,
    version: INTEGRATION_QUEUE_VERSION,
    queues: {},
  });
}

export function openIntegrationQueue(state, { repository, targetBranch, now } = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const target = targetReference({ repository, targetBranch });
  const existing = checked.queues[target.key];
  if (existing) return { state: checked, queue: existing, created: false };
  const queue = newQueue(target, at);
  const nextState = deepFreeze({ ...checked, queues: { ...checked.queues, [target.key]: queue } });
  return { state: nextState, queue: nextState.queues[target.key], created: true };
}

export function acquireWriterLease(state, {
  repository, targetBranch, writerId, now, leaseMs,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const writer = normalizeWriterId(writerId);
  const duration = normalizeLeaseMs(leaseMs);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const queue = cloneValue(existing);

  if (queue.writerLease) {
    const current = queue.writerLease;
    if (nowMs < Date.parse(current.expiresAt)) {
      fail('integration_queue/writer_busy', `target branch already has an active writer (token ${current.token})`, {
        holder: { writerId: current.writerId, token: current.token, expiresAt: current.expiresAt },
      });
    }
    expireLeaseMutable(queue, at);
  }

  queue.nextOwnershipToken += 1;
  const token = queue.nextOwnershipToken;
  const lease = {
    token,
    writerId: writer,
    acquiredAt: at,
    lastHeartbeatAt: at,
    expiresAt: iso(nowMs + duration),
    leaseMs: duration,
    candidateId: null,
  };
  queue.writerLease = lease;
  appendEvent(queue, 'writer_lease_acquired', at, {
    token, writerId: writer, expiresAt: lease.expiresAt, leaseMs: duration,
  });
  const nextState = commitQueue(checked, key, queue, at);
  return { state: nextState, lease: leaseFromQueue(nextState.queues[key].writerLease), ownershipToken: token };
}

export function heartbeatWriterLease(state, {
  repository, targetBranch, writerId, token, now, leaseMs,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const writer = normalizeWriterId(writerId);
  const tokenValue = normalizeToken(token);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const lease = assertCurrentLease(existing, { writerId: writer, token: tokenValue, nowMs });
  const duration = normalizeLeaseMs(leaseMs ?? lease.leaseMs);
  const queue = cloneValue(existing);
  const nextLease = queue.writerLease;
  const oldExpiry = Date.parse(nextLease.expiresAt);
  const extension = Math.max(oldExpiry, nowMs + duration);
  nextLease.expiresAt = iso(extension);
  nextLease.lastHeartbeatAt = at;
  nextLease.leaseMs = duration;
  appendEvent(queue, 'writer_lease_heartbeat', at, {
    token: tokenValue,
    writerId: writer,
    expiresAt: nextLease.expiresAt,
    candidateId: nextLease.candidateId,
  });
  const nextState = commitQueue(checked, key, queue, at);
  return {
    state: nextState,
    lease: leaseFromQueue(nextState.queues[key].writerLease),
    extendedByMs: extension - oldExpiry,
  };
}

export function expireWriterLease(state, { repository, targetBranch, now } = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const lease = existing.writerLease;
  if (!lease || nowMs < Date.parse(lease.expiresAt)) {
    return { state: checked, expired: false, lease: lease ? leaseFromQueue(lease) : null, requeued: [] };
  }
  const queue = cloneValue(existing);
  const result = expireLeaseMutable(queue, at);
  const nextState = commitQueue(checked, key, queue, at);
  return { state: nextState, expired: true, lease: leaseFromQueue(result.lease), requeued: result.requeued };
}

export function releaseWriterLease(state, {
  repository, targetBranch, writerId, token, now,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const writer = normalizeWriterId(writerId);
  const tokenValue = normalizeToken(token);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  assertCurrentLease(existing, { writerId: writer, token: tokenValue, nowMs });
  const queue = cloneValue(existing);
  const requeued = [];
  const candidateId = queue.writerLease.candidateId;
  if (candidateId) {
    const candidate = queue.candidates[candidateId];
    if (candidate && candidate.status === 'integrating') {
      const id = requeueIntegratingCandidateMutable(queue, candidate, { reason: 'lease-released', at });
      if (id) requeued.push(id);
    }
  }
  queue.writerLease = null;
  appendEvent(queue, 'writer_lease_released', at, {
    token: tokenValue, writerId: writer, candidateId, requeued,
  });
  const nextState = commitQueue(checked, key, queue, at);
  return { state: nextState, released: true, requeued, candidateId };
}

// ---------------------------------------------------------------------------
// Enqueue
// ---------------------------------------------------------------------------

function candidateSignatureMatches(candidate, { candidateSha, baseSha, changedFiles, resourceKeys, authorId }) {
  return candidate.submittedSha === candidateSha
    && candidate.originBaseSha === baseSha
    && candidate.author.id === authorId
    && candidate.changedFiles.length === changedFiles.length
    && candidate.changedFiles.every((item, index) => item === changedFiles[index])
    && candidate.resourceKeys.length === resourceKeys.length
    && candidate.resourceKeys.every((item, index) => item === resourceKeys[index]);
}

export function enqueueCandidate(state, {
  repository, targetBranch, candidateId, candidateSha, baseSha, changedFiles,
  resourceKeys, resources, author, title, now,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const target = targetReference({ repository, targetBranch });
  const candidateShaValue = normalizeSha(candidateSha, 'candidateSha');
  const baseShaValue = normalizeSha(baseSha, 'baseSha');
  const files = normalizeChangedFiles(changedFiles);
  const resourcesInput = [];
  if (resourceKeys !== undefined) {
    if (!Array.isArray(resourceKeys)) fail('integration_queue/invalid_input', 'resourceKeys must be an array');
    resourcesInput.push(...resourceKeys);
  }
  if (resources !== undefined) {
    if (!Array.isArray(resources)) fail('integration_queue/invalid_input', 'resources must be an array');
    resourcesInput.push(...resources);
  }
  const keys = normalizeResourceKeys(resourcesInput);
  const authorValue = normalizeAuthor(author);
  const titleValue = textValue(title, 'title', { max: MAX_TEXT });
  const existingQueue = checked.queues[target.key] ?? null;
  const id = candidateId === undefined || candidateId === null
    ? `cand_${sha256Hex([target.key, candidateShaValue, baseShaValue, authorValue.id].join('\n')).slice(0, 16)}`
    : normalizeCandidateId(candidateId);

  if (existingQueue && existingQueue.candidates[id]) {
    const existing = existingQueue.candidates[id];
    if (candidateSignatureMatches(existing, {
      candidateSha: candidateShaValue,
      baseSha: baseShaValue,
      changedFiles: files,
      resourceKeys: keys,
      authorId: authorValue.id,
    })) {
      return {
        state: checked,
        candidate: existing,
        candidateId: id,
        enqueued: false,
        duplicate: true,
        needsRebase: existing.needsRebase === true,
      };
    }
    fail('integration_queue/candidate_exists', `candidate "${id}" already exists with different content`, { candidateId: id });
  }

  const queue = existingQueue ? cloneValue(existingQueue) : newQueue(target, at);
  if (queue.baseSha === null) {
    advanceBaseMutable(queue, baseShaValue, at, 'enqueue');
  }
  const needsRebase = queue.baseSha !== baseShaValue;
  const enqueuedSeq = queue.seq + 1;
  const candidate = {
    schema: INTEGRATION_QUEUE_CANDIDATE_SCHEMA,
    id,
    queueKey: queue.key,
    title: titleValue,
    submittedSha: candidateShaValue,
    candidateSha: candidateShaValue,
    baseSha: baseShaValue,
    originBaseSha: baseShaValue,
    changedFiles: files,
    resourceKeys: keys,
    author: authorValue,
    status: 'queued',
    enqueuedAt: at,
    enqueuedSeq,
    updatedAt: at,
    attempts: 0,
    requeueCount: 0,
    lastRequeueReason: needsRebase ? 'base-stale-at-enqueue' : null,
    lastRequeueAt: null,
    needsRebase,
    activeAttempt: null,
    validation: null,
    conflict: null,
    integrated: null,
    rejected: null,
    rebases: [],
  };
  queue.candidates[id] = candidate;
  queue.candidateOrder.push(id);
  appendEvent(queue, 'candidate_enqueued', at, {
    candidateId: id,
    candidateSha: candidateShaValue,
    baseSha: baseShaValue,
    changedFiles: [...files],
    resourceKeys: [...keys],
    authorId: authorValue.id,
    needsRebase,
  });
  const nextState = commitQueue(checked, target.key, queue, at);
  return {
    state: nextState,
    candidate: nextState.queues[target.key].candidates[id],
    candidateId: id,
    enqueued: true,
    duplicate: false,
    needsRebase,
  };
}

// ---------------------------------------------------------------------------
// Target base observation and base-drift requeue
// ---------------------------------------------------------------------------

/**
 * Requeue queued/integrating candidates that are no longer based on `newBaseSha`
 * and advance the observed target base. Integrated/rejected/conflict candidates
 * are never rewritten. Resources held by requeued candidates are released.
 */
function advanceBaseMutable(queue, newBaseSha, at, source) {
  const previous = queue.baseSha;
  queue.baseSha = newBaseSha;
  queue.baseGeneration += 1;
  if (!queue.baseHistory.includes(newBaseSha)) queue.baseHistory.push(newBaseSha);

  const affected = [];
  for (const id of queue.candidateOrder) {
    const candidate = queue.candidates[id];
    if (!candidate) continue;
    if (candidate.status !== 'queued' && candidate.status !== 'integrating') continue;
    if (candidate.baseSha === newBaseSha) continue;
    if (candidate.status === 'queued' && candidate.needsRebase) continue;
    affected.push(candidate);
  }
  appendEvent(queue, 'target_base_advanced', at, {
    previousBaseSha: previous,
    baseSha: newBaseSha,
    generation: queue.baseGeneration,
    source,
    requeued: affected.map((candidate) => candidate.id),
  });

  const requeued = [];
  for (const candidate of affected) {
    const wasIntegrating = candidate.status === 'integrating';
    const released = releaseCandidateResourcesMutable(queue, candidate.id, at);
    candidate.status = 'queued';
    candidate.activeAttempt = null;
    candidate.needsRebase = true;
    candidate.requeueCount += 1;
    candidate.lastRequeueReason = wasIntegrating ? 'base-drift-inflight' : 'base-drift';
    candidate.lastRequeueAt = at;
    candidate.updatedAt = at;
    clearLeaseCandidateSlot(queue, candidate.id);
    appendEvent(queue, 'candidate_requeued', at, {
      candidateId: candidate.id,
      reason: candidate.lastRequeueReason,
      previousBaseSha: previous,
      baseSha: newBaseSha,
      requeueCount: candidate.requeueCount,
      releasedResourceKeys: released,
    });
    requeued.push(candidate.id);
  }
  queue.updatedAt = at;
  return { requeued, previousBaseSha: previous };
}

export function observeTargetBase(state, {
  repository, targetBranch, baseSha, now, source = 'observed',
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const newBase = normalizeSha(baseSha, 'baseSha');
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  if (existing.baseSha === newBase) {
    return {
      state: checked, queue: existing, changed: false, requeued: [],
      previousBaseSha: existing.baseSha, baseSha: newBase,
    };
  }
  if (existing.baseSha !== null && existing.baseHistory.includes(newBase)) {
    fail('integration_queue/base_rollback_refused',
      'new target base is a previously observed base; rewinding the target is not allowed',
      { currentBaseSha: existing.baseSha, refusedBaseSha: newBase });
  }
  const queue = cloneValue(existing);
  const result = advanceBaseMutable(queue, newBase, at, textValue(source, 'source', { max: 100 }) ?? 'observed');
  const nextState = commitQueue(checked, key, queue, at);
  return {
    state: nextState,
    queue: nextState.queues[key],
    changed: true,
    requeued: result.requeued,
    previousBaseSha: result.previousBaseSha,
    baseSha: newBase,
  };
}

// ---------------------------------------------------------------------------
// Candidate claim / resources / rejection / requeue
// ---------------------------------------------------------------------------

function applyClaimMutable(queue, candidate, { writerId, token, at, attemptNumber }) {
  candidate.status = 'integrating';
  candidate.attempts = attemptNumber;
  candidate.activeAttempt = {
    token,
    writerId,
    attempt: attemptNumber,
    startedAt: at,
    baseShaAtStart: queue.baseSha,
    candidateShaAtStart: candidate.candidateSha,
  };
  candidate.updatedAt = at;
  candidate.needsRebase = candidate.baseSha !== queue.baseSha;
  queue.writerLease.candidateId = candidate.id;
  for (const resourceKey of candidate.resourceKeys) {
    queue.resourceHolders[resourceKey] = {
      candidateId: candidate.id,
      acquiredAt: at,
      ownershipToken: token,
    };
  }
  appendEvent(queue, 'candidate_claimed', at, {
    candidateId: candidate.id,
    attempt: attemptNumber,
    token,
    writerId,
    baseSha: queue.baseSha,
    candidateSha: candidate.candidateSha,
    needsRebase: candidate.needsRebase,
    resourceKeys: [...candidate.resourceKeys],
  });
}

function claimViewFromCandidate(queue, candidate, token) {
  return {
    candidateId: candidate.id,
    attempt: candidate.activeAttempt.attempt,
    token,
    writerId: candidate.activeAttempt.writerId,
    startedAt: candidate.activeAttempt.startedAt,
    baseSha: queue.baseSha,
    candidateSha: candidate.candidateSha,
    needsRebase: candidate.needsRebase === true,
    resourceKeys: [...candidate.resourceKeys],
  };
}

/**
 * Claim one queued candidate for the current writer lease. This attains the
 * candidate's shared-resource holds (exclusive) and marks it integrating.
 * The caller must later finish via integrateCandidate(), or release/requeue.
 */
export function claimCandidate(state, {
  repository, targetBranch, writerId, token, candidateId, now,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const writer = normalizeWriterId(writerId);
  const tokenValue = normalizeToken(token);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const lease = assertCurrentLease(existing, { writerId: writer, token: tokenValue, nowMs });
  const queue = cloneValue(existing);
  let candidate = null;
  if (candidateId !== undefined && candidateId !== null) {
    const id = normalizeCandidateId(candidateId);
    candidate = queue.candidates[id] ?? null;
    if (!candidate) fail('integration_queue/candidate_not_found', `candidate "${id}" was not found`);
    if (candidate.status === 'integrating' && lease.candidateId === id
      && candidate.activeAttempt && candidate.activeAttempt.token === tokenValue
      && candidate.activeAttempt.writerId === writer) {
      return {
        state: checked,
        claim: claimViewFromCandidate(queue, candidate, tokenValue),
        idempotent: true,
      };
    }
  } else {
    for (const id of queue.candidateOrder) {
      const item = queue.candidates[id];
      if (item && item.status === 'queued') { candidate = item; break; }
    }
    if (!candidate) fail('integration_queue/no_queued_candidate', 'no queued candidate is available to claim');
  }
  if (lease.candidateId && lease.candidateId !== candidate.id) {
    fail('integration_queue/writer_has_candidate', `writer lease already claims candidate "${lease.candidateId}"`, {
      candidateId: lease.candidateId,
    });
  }
  if (candidate.status !== 'queued') {
    fail('integration_queue/candidate_not_claimable', `candidate "${candidate.id}" is ${candidate.status}, not queued`, {
      candidateId: candidate.id, status: candidate.status,
    });
  }
  const conflicts = findResourceConflicts(queue, candidate);
  if (conflicts.length > 0) {
    fail('integration_queue/resource_conflict',
      `shared resource "${conflicts[0].resourceKey}" is held by candidate "${conflicts[0].holderCandidateId}"`, {
        candidateId: candidate.id, conflicts,
      });
  }
  const attemptNumber = candidate.attempts + 1;
  applyClaimMutable(queue, candidate, { writerId: writer, token: tokenValue, at, attemptNumber });
  const nextState = commitQueue(checked, key, queue, at);
  return {
    state: nextState,
    claim: claimViewFromCandidate(nextState.queues[key], nextState.queues[key].candidates[candidate.id], tokenValue),
    idempotent: false,
  };
}

function normalizeConflicts(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_CONFLICTS)) {
    if (typeof item === 'string') out.push({ path: item, message: null, kind: null });
    else if (isRecord(item)) {
      const path = typeof item.path === 'string' ? item.path
        : typeof item.file === 'string' ? item.file : null;
      const message = typeof item.message === 'string' ? item.message
        : typeof item.reason === 'string' ? item.reason : null;
      const kind = typeof item.kind === 'string' ? item.kind : null;
      out.push({ path, message, kind });
    } else {
      out.push({ path: null, message: String(item), kind: null });
    }
  }
  out.sort((a, b) => cmp(a.path ?? '', b.path ?? '') || cmp(a.message ?? '', b.message ?? '') || cmp(a.kind ?? '', b.kind ?? ''));
  return out;
}

function diagnosticBase(queue, candidate, at) {
  return {
    candidateId: candidate.id,
    candidateSha: candidate.candidateSha,
    baseSha: queue.baseSha,
    at,
    targetBranchUnchanged: true,
    ownerEditsPreserved: true,
    resolution: {
      status: 'blocked_awaiting_owner',
      choices: INTEGRATION_RESOLUTION_CHOICES,
    },
  };
}

function buildResourceConflictDiagnostic(queue, candidate, conflicts, at) {
  const first = conflicts[0];
  return {
    code: 'shared_resource_conflict',
    message: `shared resource "${first.resourceKey}" is held by candidate "${first.holderCandidateId}"`,
    ...diagnosticBase(queue, candidate, at),
    resources: conflicts,
    diagnostics: conflicts.map((conflict) => ({
      code: 'shared_resource_held',
      resourceKey: conflict.resourceKey,
      holderCandidateId: conflict.holderCandidateId,
      holderStatus: conflict.holderStatus,
    })),
  };
}

function buildConflictDiagnostic(queue, candidate, at, {
  code, message, conflicts, failedChecks, missingRequiredChecks, checks, extra,
}) {
  const base = diagnosticBase(queue, candidate, at);
  return {
    code,
    message,
    ...base,
    ...(conflicts !== undefined ? { conflicts } : {}),
    ...(checks !== undefined ? { checks } : {}),
    ...(failedChecks !== undefined ? { failedChecks } : {}),
    ...(missingRequiredChecks !== undefined ? { missingRequiredChecks } : {}),
    ...(extra ?? {}),
  };
}

function blockCandidateMutable(queue, candidate, diagnostic, at, validation) {
  const released = releaseCandidateResourcesMutable(queue, candidate.id, at);
  candidate.status = 'conflict';
  candidate.conflict = diagnostic;
  candidate.validation = validation ?? candidate.validation ?? null;
  candidate.activeAttempt = null;
  candidate.updatedAt = at;
  candidate.needsRebase = candidate.baseSha !== queue.baseSha;
  clearLeaseCandidateSlot(queue, candidate.id);
  appendEvent(queue, 'candidate_conflict', at, {
    candidateId: candidate.id,
    code: diagnostic.code,
    candidateSha: candidate.candidateSha,
    baseSha: queue.baseSha,
    integratedSha: diagnostic.integratedSha ?? null,
    failedChecks: diagnostic.failedChecks ? diagnostic.failedChecks.map((check) => check.name) : [],
    releasedResourceKeys: released,
    requiredChoices: diagnostic.resolution?.choices?.map((choice) => choice.id) ?? [],
  });
  return released;
}

function recordStaleVerification(candidate, queue, at, { code, expected, observed, message }) {
  const released = releaseCandidateResourcesMutable(queue, candidate.id, at);
  candidate.status = 'queued';
  candidate.activeAttempt = null;
  candidate.needsRebase = candidate.baseSha !== queue.baseSha;
  candidate.validation = { status: 'stale', code, at, expected, observed, message };
  candidate.lastRequeueReason = 'stale-verification';
  candidate.lastRequeueAt = at;
  candidate.requeueCount += 1;
  candidate.updatedAt = at;
  clearLeaseCandidateSlot(queue, candidate.id);
  appendEvent(queue, 'candidate_requeued', at, {
    candidateId: candidate.id,
    reason: 'stale-verification',
    code,
    requeueCount: candidate.requeueCount,
    releasedResourceKeys: released,
  });
  return {
    status: 'requeued',
    kind: 'stale_verification',
    code,
    candidateId: candidate.id,
    expected,
    observed,
    message,
  };
}

export function rejectCandidate(state, {
  repository, targetBranch, candidateId, now, reason,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const id = normalizeCandidateId(candidateId);
  const candidate = existing.candidates[id] ?? null;
  if (!candidate) fail('integration_queue/candidate_not_found', `candidate "${id}" was not found`);
  if (candidate.status === 'integrated') {
    fail('integration_queue/cannot_reject_integrated', 'an integrated candidate cannot be rejected; that would be a destructive rollback');
  }
  if (candidate.status === 'rejected') {
    return { state: checked, candidate, rejected: false };
  }
  const queue = cloneValue(existing);
  const target = queue.candidates[id];
  const reasonValue = textValue(reason, 'reason', { max: MAX_TEXT }) ?? 'rejected';
  releaseCandidateResourcesMutable(queue, id, at);
  target.status = 'rejected';
  target.activeAttempt = null;
  target.updatedAt = at;
  target.rejected = { at, reason: reasonValue };
  clearLeaseCandidateSlot(queue, id);
  appendEvent(queue, 'candidate_rejected', at, {
    candidateId: id, reason: reasonValue, previousStatus: candidate.status,
  });
  const nextState = commitQueue(checked, key, queue, at);
  return { state: nextState, candidate: nextState.queues[key].candidates[id], rejected: true };
}

/**
 * Explicitly requeue a blocked/queued candidate, optionally with a repaired
 * candidate commit, base, changed-file list or resource declaration. Merged
 * (integrated) candidates cannot be requeued — that would silently undo work.
 */
export function requeueCandidate(state, {
  repository, targetBranch, candidateId, now, reason,
  candidateSha, baseSha, changedFiles, resourceKeys, resources,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const id = normalizeCandidateId(candidateId);
  const candidate = existing.candidates[id] ?? null;
  if (!candidate) fail('integration_queue/candidate_not_found', `candidate "${id}" was not found`);
  if (candidate.status === 'integrated') {
    fail('integration_queue/cannot_requeue_integrated', 'an integrated candidate cannot be requeued; submit a new candidate instead');
  }

  const updates = {};
  if (candidateSha !== undefined && candidateSha !== null) {
    const value = normalizeSha(candidateSha, 'candidateSha');
    if (value !== candidate.candidateSha) { updates.candidateSha = value; updates.submittedSha = value; }
  }
  if (baseSha !== undefined && baseSha !== null) {
    const value = normalizeSha(baseSha, 'baseSha');
    if (value !== candidate.baseSha) updates.baseSha = value;
  }
  if (changedFiles !== undefined && changedFiles !== null) {
    const value = normalizeChangedFiles(changedFiles);
    if (!candidate.changedFiles.every((item, index) => item === value[index]) || candidate.changedFiles.length !== value.length) {
      updates.changedFiles = value;
    }
  }
  if (resourceKeys !== undefined || resources !== undefined) {
    const input = [];
    if (resourceKeys !== undefined) {
      if (!Array.isArray(resourceKeys)) fail('integration_queue/invalid_input', 'resourceKeys must be an array');
      input.push(...resourceKeys);
    }
    if (resources !== undefined) {
      if (!Array.isArray(resources)) fail('integration_queue/invalid_input', 'resources must be an array');
      input.push(...resources);
    }
    const value = normalizeResourceKeys(input);
    if (!candidate.resourceKeys.every((item, index) => item === value[index]) || candidate.resourceKeys.length !== value.length) {
      updates.resourceKeys = value;
    }
  }
  const hasUpdate = Object.keys(updates).length > 0;
  if (candidate.status === 'queued' && !hasUpdate) {
    return { state: checked, candidate, requeued: false, needsRebase: candidate.needsRebase === true };
  }

  const queue = cloneValue(existing);
  const target = queue.candidates[id];
  const previousStatus = target.status;
  releaseCandidateResourcesMutable(queue, id, at);
  Object.assign(target, updates);
  if (updates.candidateSha) target.rebases = [];
  target.status = 'queued';
  target.activeAttempt = null;
  target.updatedAt = at;
  target.conflict = null;
  target.validation = null;
  target.integrated = null;
  target.rejected = null;
  target.needsRebase = target.baseSha !== queue.baseSha;
  target.requeueCount += 1;
  target.lastRequeueReason = textValue(reason, 'reason', { max: MAX_TEXT }) ?? 'requeued';
  target.lastRequeueAt = at;
  clearLeaseCandidateSlot(queue, id);
  appendEvent(queue, 'candidate_requeued', at, {
    candidateId: id,
    reason: target.lastRequeueReason,
    previousStatus,
    candidateSha: target.candidateSha,
    baseSha: target.baseSha,
    needsRebase: target.needsRebase,
    updated: hasUpdate,
    requeueCount: target.requeueCount,
  });
  const nextState = commitQueue(checked, key, queue, at);
  return {
    state: nextState,
    candidate: nextState.queues[key].candidates[id],
    requeued: true,
    needsRebase: nextState.queues[key].candidates[id].needsRebase,
  };
}

/**
 * Explicit owner decision to release a candidate's exclusive shared-resource
 * holds (for example after an integration completed, or before rejecting a
 * candidate). Refused while the candidate is integrating.
 */
export function releaseCandidateResources(state, {
  repository, targetBranch, candidateId, now, reason,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const { queue: existing, key } = requireQueue(checked, repository, targetBranch);
  const id = normalizeCandidateId(candidateId);
  const candidate = existing.candidates[id] ?? null;
  if (!candidate) fail('integration_queue/candidate_not_found', `candidate "${id}" was not found`);
  if (candidate.status === 'integrating') {
    fail('integration_queue/candidate_integrating', 'release or expire the writer lease before releasing resources of an integrating candidate');
  }
  const held = Object.keys(existing.resourceHolders).filter((resourceKey) => existing.resourceHolders[resourceKey].candidateId === id).sort(cmp);
  if (held.length === 0) return { state: checked, released: [] };
  const queue = cloneValue(existing);
  const released = releaseCandidateResourcesMutable(queue, id, at);
  appendEvent(queue, 'candidate_resources_released', at, {
    candidateId: id,
    resourceKeys: released,
    reason: textValue(reason, 'reason', { max: MAX_TEXT }),
  });
  const nextState = commitQueue(checked, key, queue, at);
  return { state: nextState, released };
}

// ---------------------------------------------------------------------------
// Injected workspace operations + exact-candidate combined validation
// ---------------------------------------------------------------------------

function requireOperations(operations) {
  if (!isRecord(operations)) {
    fail('integration_queue/invalid_operations', 'operations must be an object of injected workspace functions');
  }
  for (const name of REQUIRED_INTEGRATION_OPERATIONS) {
    if (typeof operations[name] !== 'function') {
      fail('integration_queue/invalid_operations', `operations.${name} must be a function`, { operation: name });
    }
  }
  return operations;
}

function callOperation(operations, name, input) {
  try {
    return operations[name](input);
  } catch (error) {
    if (error instanceof IntegrationQueueError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    fail('integration_queue/operation_failed', `injected operation ${name} failed: ${message}`, {
      operation: name, cause: message,
    });
  }
}

function normalizeChecks(rawChecks) {
  if (!Array.isArray(rawChecks) || rawChecks.length === 0) {
    fail('integration_queue/invalid_operation_result', 'runCombinedChecks must return a non-empty checks array');
  }
  const seen = new Set();
  const checks = [];
  for (const item of rawChecks) {
    if (!isRecord(item)) fail('integration_queue/invalid_operation_result', 'each combined check must be an object');
    const nameRaw = typeof item.name === 'string' ? item.name : item.id;
    if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
      fail('integration_queue/invalid_operation_result', 'each combined check needs a non-empty name');
    }
    const name = nameRaw.trim();
    if (name.length > 200) fail('integration_queue/invalid_operation_result', 'check name is too long');
    if (seen.has(name)) fail('integration_queue/invalid_operation_result', `duplicate combined check name "${name}"`);
    seen.add(name);
    if (typeof item.passed !== 'boolean') {
      fail('integration_queue/invalid_operation_result', `combined check "${name}" must report boolean passed`);
    }
    const message = typeof item.message === 'string' ? item.message.trim().slice(0, 1000) || null : null;
    checks.push({ name, passed: item.passed, message });
  }
  checks.sort((a, b) => cmp(a.name, b.name));
  return checks;
}

function normalizeCheckDiagnostics(raw) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') return [{ message: raw }];
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 100)) {
    if (typeof item === 'string') out.push({ message: item });
    else if (isRecord(item)) {
      out.push(sanitizeJsonValue(item));
    } else {
      out.push({ message: String(item) });
    }
  }
  return out;
}

function requireShaOrNull(value) {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value.trim())
    ? value.trim().toLowerCase() : null;
}

/**
 * Drive one integration attempt through the injected disposable workspace
 * contract. The current writer token must be live; a queued candidate is
 * claimed automatically (or an integrating candidate already claimed by this
 * token is resumed). Any invalid/stale check echo requeues the candidate and
 * never advances the target base.
 *
 * The caller-provided `operations` must implement:
 *   createWorkspace({repository,targetBranch,baseSha,candidateSha,candidateId,attempt,token,writerId})
 *     -> {workspaceId, disposable:true, baseSha, candidateSha}
 *   rebaseCandidate({workspaceId,candidateId,candidateSha,ontoBaseSha,attempt,token,writerId})
 *     -> {ok:true,candidateSha,baseSha} | {ok:false,conflicts:[...]}
 *   mergeCandidate({workspaceId,candidateId,candidateSha,baseSha,attempt,token,writerId})
 *     -> {ok:true,integratedSha,baseSha} | {ok:false,conflicts:[...]}
 *   runCombinedChecks({workspaceId,candidateId,candidateSha,baseSha,integratedSha,requiredChecks,attempt,token,writerId})
 *     -> {candidateSha,baseSha,integratedSha,passed,checks:[{name,passed,message?}],diagnostics?}
 *   disposeWorkspace({workspaceId,candidateId,attempt,token,writerId}) -> void | {disposed:true}
 *
 * P0-CI-MERGE-GATE optional hook: `mergeGate` is a caller-supplied function
 * invoked after the combined checks pass and BEFORE the candidate is marked
 * `integrated` / the target base advances. It receives a frozen view
 * `{candidate, repository, targetBranch, baseSha, integratedSha, checks,
 * requiredChecks, now, writerId, token, attempt}` and must explicitly return
 * `{allowed: true}`. Any other result (missing/false/rejected decision or a
 * thrown error) blocks the candidate with
 * `outcome.kind === 'local_ci_merge_gate_rejected'` and leaves the target base
 * unchanged. Omitting `mergeGate` preserves the historical behaviour for
 * existing callers; the real-git controlled integrator in
 * apps/local-runtime/src/localCIMergeGateIntegrator.js always supplies it.
 */
export function integrateCandidate({
  state, repository, targetBranch, writerId, token, candidateId, now, operations, requiredChecks, mergeGate = null,
} = {}) {
  const checked = requireState(state);
  const nowMs = requireNow(now);
  const at = iso(nowMs);
  const writer = normalizeWriterId(writerId);
  const tokenValue = normalizeToken(token);
  const ops = requireOperations(operations);
  const required = normalizeRequiredChecks(requiredChecks);
  if (mergeGate !== null && typeof mergeGate !== 'function') {
    fail('integration_queue/invalid_merge_gate', 'mergeGate must be a function when supplied');
  }
  const { queue: existing, key, repository: canonicalRepo, targetBranch: canonicalBranch } =
    requireQueue(checked, repository, targetBranch);
  assertCurrentLease(existing, { writerId: writer, token: tokenValue, nowMs });

  // Make the mutable queue copy before any transition.
  const queue = cloneValue(existing);
  let candidate = null;
  if (candidateId !== undefined && candidateId !== null) {
    const id = normalizeCandidateId(candidateId);
    candidate = queue.candidates[id] ?? null;
    if (!candidate) fail('integration_queue/candidate_not_found', `candidate "${id}" was not found`);
  } else {
    for (const id of queue.candidateOrder) {
      const item = queue.candidates[id];
      if (item && item.status === 'queued') { candidate = item; break; }
    }
    if (!candidate) fail('integration_queue/no_queued_candidate', 'no queued candidate is available to integrate');
  }

  if (candidate.status === 'integrated') {
    fail('integration_queue/candidate_already_integrated', `candidate "${candidate.id}" is already integrated`);
  }
  if (candidate.status === 'conflict' || candidate.status === 'rejected') {
    fail('integration_queue/candidate_blocked',
      `candidate "${candidate.id}" is ${candidate.status}; explicitly requeue it before retrying integration`, {
        candidateId: candidate.id, status: candidate.status,
      });
  }
  if (candidate.status === 'integrating') {
    if (!queue.writerLease || queue.writerLease.candidateId !== candidate.id
      || !candidate.activeAttempt || candidate.activeAttempt.token !== tokenValue
      || candidate.activeAttempt.writerId !== writer) {
      fail('integration_queue/candidate_already_claimed', `candidate "${candidate.id}" is claimed by another attempt`);
    }
  } else if (candidate.status === 'queued') {
    if (queue.writerLease.candidateId) {
      fail('integration_queue/writer_has_candidate',
        `writer lease already claims candidate "${queue.writerLease.candidateId}"`, {
          candidateId: queue.writerLease.candidateId,
        });
    }
    const conflicts = findResourceConflicts(queue, candidate);
    if (conflicts.length > 0) {
      const diagnostic = buildResourceConflictDiagnostic(queue, candidate, conflicts, at);
      blockCandidateMutable(queue, candidate, diagnostic, at, null);
      const nextState = commitQueue(checked, key, queue, at);
      return {
        state: nextState,
        outcome: { status: 'blocked', kind: 'shared_resource_conflict', candidateId: candidate.id, diagnostic },
        candidate: nextState.queues[key].candidates[candidate.id],
        workspaceDisposed: true,
        workspaceCreated: false,
      };
    }
    applyClaimMutable(queue, candidate, {
      writerId: writer, token: tokenValue, at, attemptNumber: candidate.attempts + 1,
    });
  } else {
    fail('integration_queue/invalid_transition', `candidate "${candidate.id}" has unsupported status ${candidate.status}`);
  }

  const attempt = candidate.activeAttempt;
  const attemptNumber = attempt.attempt;
  let workspaceId = null;
  let outcome = null;
  let workspaceDisposed = false;
  let cleanupError = null;

  const disposeWorkspace = () => {
    if (workspaceId === null) { workspaceDisposed = true; return; }
    try {
      const disposed = ops.disposeWorkspace({
        workspaceId, candidateId: candidate.id, attempt: attemptNumber, token: tokenValue, writerId: writer,
      });
      if (disposed === false || (isRecord(disposed) && disposed.disposed === false)) {
        workspaceDisposed = false;
        cleanupError = 'disposeWorkspace reported disposed:false';
      } else {
        workspaceDisposed = true;
      }
    } catch (error) {
      workspaceDisposed = false;
      cleanupError = error instanceof Error ? error.message : String(error);
    }
  };

  try {
    const created = callOperation(ops, 'createWorkspace', {
      repository: canonicalRepo,
      targetBranch: canonicalBranch,
      baseSha: queue.baseSha,
      candidateSha: candidate.candidateSha,
      candidateId: candidate.id,
      attempt: attemptNumber,
      token: tokenValue,
      writerId: writer,
    });
    if (!isRecord(created) || typeof created.workspaceId !== 'string' || !created.workspaceId.trim()) {
      fail('integration_queue/invalid_operation_result', 'createWorkspace must return a non-empty workspaceId');
    }
    workspaceId = created.workspaceId.trim();
    if (created.disposable !== true) {
      fail('integration_queue/invalid_operation_result', 'createWorkspace must return disposable:true');
    }
    if (created.baseSha !== queue.baseSha || created.candidateSha !== candidate.candidateSha) {
      outcome = recordStaleVerification(candidate, queue, at, {
        code: 'workspace-base-or-candidate-mismatch',
        expected: { candidateSha: candidate.candidateSha, baseSha: queue.baseSha },
        observed: { candidateSha: created.candidateSha ?? null, baseSha: created.baseSha ?? null },
        message: 'disposable workspace was not created from the exact candidate and current target base',
      });
    }

    if (!outcome && candidate.baseSha !== queue.baseSha) {
      const rebased = callOperation(ops, 'rebaseCandidate', {
        workspaceId,
        candidateId: candidate.id,
        candidateSha: candidate.candidateSha,
        ontoBaseSha: queue.baseSha,
        attempt: attemptNumber,
        token: tokenValue,
        writerId: writer,
      });
      if (!isRecord(rebased)) {
        fail('integration_queue/invalid_operation_result', 'rebaseCandidate must return an object');
      }
      if (rebased.ok !== true) {
        const conflicts = normalizeConflicts(rebased.conflicts);
        const diagnostic = buildConflictDiagnostic(queue, candidate, at, {
          code: 'rebase_conflict',
          message: `rebasing candidate "${candidate.id}" onto the current target base conflicted`,
          conflicts,
          extra: { integrationStage: 'rebase', ontoBaseSha: queue.baseSha },
        });
        blockCandidateMutable(queue, candidate, diagnostic, at, {
          status: 'failed', stage: 'rebase', conflicts, at,
          candidateSha: candidate.candidateSha, baseSha: queue.baseSha,
        });
        outcome = { status: 'blocked', kind: 'rebase_conflict', candidateId: candidate.id, diagnostic };
      } else if (rebased.baseSha !== queue.baseSha) {
        outcome = recordStaleVerification(candidate, queue, at, {
          code: 'rebase-base-mismatch',
          expected: { baseSha: queue.baseSha, candidateSha: candidate.candidateSha },
          observed: { baseSha: rebased.baseSha ?? null, candidateSha: rebased.candidateSha ?? null },
          message: 'rebase result does not target the exact current base',
        });
      } else if (requireShaOrNull(rebased.candidateSha) === null
        || requireShaOrNull(rebased.candidateSha) === candidate.candidateSha) {
        outcome = recordStaleVerification(candidate, queue, at, {
          code: 'rebase-candidate-invalid',
          expected: { baseSha: queue.baseSha, candidateSha: candidate.candidateSha },
          observed: { baseSha: rebased.baseSha ?? null, candidateSha: rebased.candidateSha ?? null },
          message: 'rebased candidate must be a new full commit id when the target base changed',
        });
      } else {
        const fromSha = candidate.candidateSha;
        const toSha = requireShaOrNull(rebased.candidateSha);
        candidate.rebases.push({
          at, attempt: attemptNumber, fromSha, toSha, ontoBaseSha: queue.baseSha,
        });
        candidate.candidateSha = toSha;
        candidate.baseSha = queue.baseSha;
        candidate.needsRebase = false;
        candidate.updatedAt = at;
        appendEvent(queue, 'candidate_rebased', at, {
          candidateId: candidate.id, attempt: attemptNumber, fromSha, toSha, ontoBaseSha: queue.baseSha,
        });
      }
    } else if (!outcome) {
      candidate.needsRebase = false;
    }

    let integratedSha = null;
    if (!outcome) {
      const merged = callOperation(ops, 'mergeCandidate', {
        workspaceId,
        candidateId: candidate.id,
        candidateSha: candidate.candidateSha,
        baseSha: queue.baseSha,
        attempt: attemptNumber,
        token: tokenValue,
        writerId: writer,
      });
      if (!isRecord(merged)) fail('integration_queue/invalid_operation_result', 'mergeCandidate must return an object');
      if (merged.ok !== true) {
        const conflicts = normalizeConflicts(merged.conflicts);
        const diagnostic = buildConflictDiagnostic(queue, candidate, at, {
          code: 'merge_conflict',
          message: `merging candidate "${candidate.id}" into the current target base conflicted`,
          conflicts,
          extra: { integrationStage: 'merge' },
        });
        blockCandidateMutable(queue, candidate, diagnostic, at, {
          status: 'failed', stage: 'merge', conflicts, at,
          candidateSha: candidate.candidateSha, baseSha: queue.baseSha,
        });
        outcome = { status: 'blocked', kind: 'merge_conflict', candidateId: candidate.id, diagnostic };
      } else if (merged.baseSha !== queue.baseSha) {
        outcome = recordStaleVerification(candidate, queue, at, {
          code: 'merge-base-mismatch',
          expected: { baseSha: queue.baseSha, candidateSha: candidate.candidateSha, integratedSha: requireShaOrNull(merged.integratedSha) },
          observed: { baseSha: merged.baseSha ?? null, candidateSha: candidate.candidateSha, integratedSha: requireShaOrNull(merged.integratedSha) },
          message: 'merge result was not produced on the exact current base',
        });
      } else if (requireShaOrNull(merged.integratedSha) === null) {
        outcome = recordStaleVerification(candidate, queue, at, {
          code: 'merge-integrated-sha-invalid',
          expected: { baseSha: queue.baseSha, candidateSha: candidate.candidateSha, integratedSha: null },
          observed: { baseSha: merged.baseSha ?? null, candidateSha: candidate.candidateSha, integratedSha: merged.integratedSha ?? null },
          message: 'merge result must include the full integrated commit id',
        });
      } else if (merged.integratedSha.toLowerCase() === queue.baseSha
        || queue.baseHistory.includes(merged.integratedSha.toLowerCase())) {
        outcome = recordStaleVerification(candidate, queue, at, {
          code: 'merge-result-not-new',
          expected: { baseSha: queue.baseSha, candidateSha: candidate.candidateSha, integratedSha: null },
          observed: { baseSha: merged.baseSha ?? null, candidateSha: candidate.candidateSha, integratedSha: merged.integratedSha ?? null },
          message: 'integrated commit must be a new commit, not the current or a historical target base',
        });
      } else {
        integratedSha = merged.integratedSha.toLowerCase();
      }
    }

    if (!outcome) {
      const rawChecks = callOperation(ops, 'runCombinedChecks', {
        workspaceId,
        candidateId: candidate.id,
        candidateSha: candidate.candidateSha,
        baseSha: queue.baseSha,
        integratedSha,
        requiredChecks: [...required],
        attempt: attemptNumber,
        token: tokenValue,
        writerId: writer,
      });
      if (!isRecord(rawChecks)) fail('integration_queue/invalid_operation_result', 'runCombinedChecks must return an object');
      const expectedEcho = {
        candidateSha: candidate.candidateSha, baseSha: queue.baseSha, integratedSha,
      };
      const observedEcho = {
        candidateSha: requireShaOrNull(rawChecks.candidateSha) ?? rawChecks.candidateSha ?? null,
        baseSha: requireShaOrNull(rawChecks.baseSha) ?? rawChecks.baseSha ?? null,
        integratedSha: requireShaOrNull(rawChecks.integratedSha) ?? rawChecks.integratedSha ?? null,
      };
      if (observedEcho.candidateSha !== expectedEcho.candidateSha
        || observedEcho.baseSha !== expectedEcho.baseSha
        || observedEcho.integratedSha !== expectedEcho.integratedSha) {
        outcome = recordStaleVerification(candidate, queue, at, {
          code: 'check-result-mismatch',
          expected: expectedEcho,
          observed: observedEcho,
          message: 'combined checks did not run against the exact candidate commit, base commit and integrated commit',
        });
      } else if (typeof rawChecks.passed !== 'boolean') {
        fail('integration_queue/invalid_operation_result', 'runCombinedChecks must report boolean passed');
      } else {
        const checks = normalizeChecks(rawChecks.checks);
        const failedChecks = checks.filter((check) => check.passed !== true);
        const missingRequiredChecks = required.filter((name) => !checks.some((check) => check.name === name));
        const reportedPass = rawChecks.passed === true;
        const passed = reportedPass && failedChecks.length === 0 && missingRequiredChecks.length === 0;
        if (!passed) {
          const diagnostic = buildConflictDiagnostic(queue, candidate, at, {
            code: 'combined_check_failed',
            message: `combined checks failed for candidate "${candidate.id}" on base ${queue.baseSha}`,
            checks,
            failedChecks,
            missingRequiredChecks,
            extra: {
              integratedSha,
              reportedPass,
              semantic: true,
              combined: true,
              diagnostics: normalizeCheckDiagnostics(rawChecks.diagnostics),
            },
          });
          const validation = {
            status: 'failed', stage: 'combined_checks', at,
            candidateSha: candidate.candidateSha, baseSha: queue.baseSha, integratedSha,
            checks, failedChecks, missingRequiredChecks, reportedPass,
          };
          blockCandidateMutable(queue, candidate, diagnostic, at, validation);
          outcome = { status: 'blocked', kind: 'combined_check_failed', candidateId: candidate.id, diagnostic };
        } else {
          // P0-CI-MERGE-GATE hook: a caller-supplied Local CI merge gate must
          // explicitly allow this exact candidate/base/integrated-commit before
          // the candidate can be marked integrated or the base can advance.
          if (typeof mergeGate === 'function') {
            const gateInput = Object.freeze({
              candidate: Object.freeze({
                candidateId: candidate.id,
                candidateSha: candidate.candidateSha,
                baseSha: queue.baseSha,
                integratedSha,
                changedFiles: Object.freeze([...candidate.changedFiles]),
                requiredChecks: Object.freeze([...required]),
                checks: Object.freeze(checks.map((check) => Object.freeze({ name: check.name, passed: check.passed }))),
                attempt: attemptNumber,
              }),
              repository: canonicalRepo,
              targetBranch: canonicalBranch,
              baseSha: queue.baseSha,
              integratedSha,
              checks: Object.freeze(checks.map((check) => Object.freeze({ ...check }))),
              requiredChecks: Object.freeze([...required]),
              now: at,
              writerId: writer,
              token: tokenValue,
              attempt: attemptNumber,
            });
            let gateResult = null;
            try {
              gateResult = mergeGate(gateInput);
            } catch (error) {
              gateResult = {
                allowed: false,
                code: 'local_ci_merge_gate/error',
                findings: [{ code: 'local_ci_merge_gate/error', message: error instanceof Error ? error.message : String(error) }],
              };
            }
            if (!isRecord(gateResult) || gateResult.allowed !== true) {
              const gateFindings = isRecord(gateResult) && Array.isArray(gateResult.findings) ? gateResult.findings : [];
              const gateFindingCodes = [];
              for (const finding of gateFindings) {
                if (isRecord(finding) && typeof finding.code === 'string' && !gateFindingCodes.includes(finding.code)) {
                  gateFindingCodes.push(finding.code);
                }
                if (gateFindingCodes.length >= 100) break;
              }
              const gateSummary = {
                allowed: false,
                code: isRecord(gateResult) && typeof gateResult.code === 'string' ? gateResult.code : 'local_ci_merge_gate/rejected',
                findingCodes: gateFindingCodes,
                bindingDigest: isRecord(gateResult) && typeof gateResult.bindingDigest === 'string' ? gateResult.bindingDigest : null,
              };
              const diagnostic = buildConflictDiagnostic(queue, candidate, at, {
                code: 'local_ci_merge_gate_rejected',
                message: `Local CI merge gate rejected candidate "${candidate.id}" on base ${queue.baseSha}`,
                checks,
                extra: { integratedSha, semantic: true, combined: true, mergeGate: gateSummary },
              });
              blockCandidateMutable(queue, candidate, diagnostic, at, {
                status: 'failed', stage: 'local_ci_merge_gate', at,
                candidateSha: candidate.candidateSha, baseSha: queue.baseSha, integratedSha,
                mergeGate: gateSummary,
              });
              outcome = { status: 'blocked', kind: 'local_ci_merge_gate_rejected', candidateId: candidate.id, diagnostic };
            }
          }
          if (!outcome) {
            const previousBaseSha = queue.baseSha;
            candidate.integrated = {
              candidateSha: candidate.candidateSha,
              baseSha: previousBaseSha,
              integratedSha,
              checks,
              verifiedAt: at,
              writerId: writer,
              token: tokenValue,
              attempt: attemptNumber,
            };
            candidate.validation = {
              status: 'passed', at,
              candidateSha: candidate.candidateSha, baseSha: previousBaseSha, integratedSha, checks,
            };
            candidate.status = 'integrated';
            candidate.conflict = null;
            candidate.activeAttempt = null;
            candidate.updatedAt = at;
            candidate.needsRebase = false;
            clearLeaseCandidateSlot(queue, candidate.id);
            appendEvent(queue, 'candidate_integrated', at, {
              candidateId: candidate.id,
              attempt: attemptNumber,
              token: tokenValue,
              writerId: writer,
              candidateSha: candidate.candidateSha,
              previousBaseSha,
              integratedSha,
              checks: checks.map((check) => ({ name: check.name, passed: check.passed })),
            });
            advanceBaseMutable(queue, integratedSha, at, 'integration');
            outcome = {
              status: 'integrated',
              candidateId: candidate.id,
              candidateSha: candidate.candidateSha,
              baseShaBefore: previousBaseSha,
              integratedSha,
              checks,
              attempt: attemptNumber,
              token: tokenValue,
              writerId: writer,
            };
          }
        }
      }
    }
  } catch (error) {
    disposeWorkspace();
    if (error instanceof IntegrationQueueError) {
      if (cleanupError) error.details = { ...error.details, cleanupError };
      throw error;
    }
    throw error;
  }

  disposeWorkspace();
  if (cleanupError) {
    appendEvent(queue, 'workspace_cleanup_failed', at, {
      candidateId: candidate.id, attempt: attemptNumber, message: cleanupError,
    });
    outcome = { ...outcome, workspaceDisposed: false, cleanupError };
  } else if (outcome) {
    outcome = { ...outcome, workspaceDisposed: true };
  }
  const nextState = commitQueue(checked, key, queue, at);
  return {
    state: nextState,
    outcome,
    candidate: nextState.queues[key].candidates[candidate.id],
    workspaceCreated: workspaceId !== null,
    workspaceDisposed,
    ...(cleanupError ? { cleanupError } : {}),
  };
}

// ---------------------------------------------------------------------------
// Views / deterministic snapshots
// ---------------------------------------------------------------------------

export function getIntegrationQueue(state, { repository, targetBranch } = {}) {
  const checked = requireState(state);
  const { queue } = lookupQueue(checked, repository, targetBranch);
  return queue;
}

export function getIntegrationCandidate(state, { repository, targetBranch, candidateId } = {}) {
  const checked = requireState(state);
  const { queue } = lookupQueue(checked, repository, targetBranch);
  if (!queue) return null;
  const id = normalizeCandidateId(candidateId);
  return queue.candidates[id] ?? null;
}

/**
 * Frozen deterministic snapshot. With a target returns a clone of that queue;
 * without one returns a clone of the whole state. Returned snapshots are deeply
 * frozen and safe to compare/serialize.
 */
export function snapshotIntegrationQueue(state, { repository, targetBranch } = {}) {
  const checked = requireState(state);
  if (repository === undefined && targetBranch === undefined) {
    return deepFreeze(cloneValue(checked));
  }
  const { queue } = lookupQueue(checked, repository, targetBranch);
  return queue ? deepFreeze(cloneValue(queue)) : null;
}

/** Stable SHA-256 digest over canonical (sorted-key) JSON for state equality. */
export function integrationQueueDigest(state) {
  const checked = requireState(state);
  return `sha256:${sha256Hex(canonicalJson(checked))}`;
}

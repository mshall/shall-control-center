// shall-plugins / V6.5 §6 — safe metadata store for plugin connections.
//
// The connection lifecycle keeps *public* account metadata (records), default
// connection ids, the redacted audit ring and a hash-only pending-attempt
// index. None of that is a credential, but it still needs to survive a restart
// so a connected account does not disappear (and its Keychain item is not
// orphaned). This module is the durable half:
//
//   * a single JSON file under the profile data directory, written atomically
//     with mode 0600 (restricted to the current user);
//   * strict, non-throwing validation on read. A corrupt / symlinked /
//     oversized / malformed file is treated as "no persisted metadata" and the
//     caller starts with an empty state, never with partially trusted data;
//   * an explicit allow-list for the document envelope and the attempt index,
//     and only the five known state keys inside a scope. Every connection
//     record / audit entry is then rebuilt from its own allow-list by the
//     lifecycle's `hydrateState` — extra fields (for example an injected
//     `accessToken` or `refreshToken`) are dropped, never trusted.
//
// Secrets stay out of this file by design. Credentials live only in the
// injected secure vault (macOS Keychain by default), addressed by the stable
// `conn_…` connection id; pending OAuth attempts are never persisted with
// their state / nonce / PKCE verifier — only a SHA-256 state hash and the
// binding-cookie hash are kept so an expired or interrupted attempt can be
// recognised and cleaned up.

import {
  chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';

export const CONNECTION_STORE_FORMAT = 'shall.plugin-connections.metadata';
export const CONNECTION_STORE_VERSION = 1;
export const CONNECTION_STORE_FILENAME = 'plugin-connections.json';
export const CONNECTION_STORE_FILE_MODE = 0o600;
export const CONNECTION_STORE_MAX_BYTES = 32 * 1024 * 1024;

const CONTROL = /[\u0000-\u001f\u007f]/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
const ATTEMPT_ID = /^att_[A-Za-z0-9-]{8,64}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function text(value, max = 200) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) return null;
  return trimmed;
}

function slug(value) {
  return typeof value === 'string' && SLUG.test(value) ? value : null;
}

function identifier(value) {
  return typeof value === 'string' && IDENTIFIER.test(value) ? value : null;
}

function hex64(value) {
  return typeof value === 'string' && HEX64.test(value) ? value : null;
}

function iso(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function route(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000 || CONTROL.test(value)) return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  return value;
}

/** An empty, well-formed persisted document. */
export function emptyConnectionStoreDocument() {
  return {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: null,
    scopes: [],
    attempts: [],
  };
}

/**
 * Validate one hash-only pending attempt index entry. Only the allow-listed
 * fields below survive; the raw state, nonce, PKCE verifier, authorization
 * code and cookies are never accepted from disk.
 */
export function sanitizeAttemptIndexEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const attemptId = typeof raw.attemptId === 'string' && ATTEMPT_ID.test(raw.attemptId) ? raw.attemptId : null;
  const stateHash = hex64(raw.stateHash);
  const providerId = slug(raw.providerId);
  const userKey = text(raw.userKey);
  const workspaceId = text(raw.workspaceId);
  const windowId = text(raw.windowId);
  const returnRoute = route(raw.route);
  const createdAt = iso(raw.createdAt);
  const expiresAt = iso(raw.expiresAt);
  const bindingHash = hex64(raw.bindingHash);
  const sessionOk = raw.sessionId === null || raw.sessionId === undefined || identifier(raw.sessionId) !== null;
  const accountOk = raw.accountId === null || raw.accountId === undefined || identifier(raw.accountId) !== null;
  if (!attemptId || !stateHash || !providerId || !userKey || !workspaceId || !windowId
    || !returnRoute || !createdAt || !expiresAt || !bindingHash || !sessionOk || !accountOk) return null;
  return {
    attemptId,
    stateHash,
    providerId,
    userKey,
    workspaceId,
    windowId,
    route: returnRoute,
    createdAt,
    expiresAt,
    bindingHash,
    sessionId: raw.sessionId === null || raw.sessionId === undefined ? null : raw.sessionId,
    accountId: raw.accountId === null || raw.accountId === undefined ? null : raw.accountId,
  };
}

/**
 * Structural validation of the whole persisted document. Scope state is only
 * checked to be a plain object here; the lifecycle's `hydrateState` validates
 * every connection record, default, audit entry and attempt against the
 * current provider flow. Never throws.
 */
export function sanitizeConnectionStoreDocument(input) {
  const empty = emptyConnectionStoreDocument();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, state: empty, warnings: ['document_not_object'] };
  }
  if (input.format !== undefined && input.format !== CONNECTION_STORE_FORMAT) {
    return { ok: false, state: empty, warnings: ['format_mismatch'] };
  }
  if (input.version !== CONNECTION_STORE_VERSION) {
    return { ok: false, state: empty, warnings: ['version_unsupported'] };
  }
  const warnings = [];
  const scopes = [];
  if (Array.isArray(input.scopes)) {
    for (const raw of input.scopes.slice(0, 500)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { warnings.push('scope_not_object'); continue; }
      const userKey = text(raw.userKey);
      const workspaceId = text(raw.workspaceId);
      const providerId = slug(raw.providerId);
      const state = raw.state && typeof raw.state === 'object' && !Array.isArray(raw.state) ? raw.state : null;
      if (!userKey || !workspaceId || !providerId || !state) { warnings.push('scope_invalid'); continue; }
      scopes.push({
        userKey, workspaceId, providerId,
        state: {
          ...(state.version === undefined ? {} : { version: state.version }),
          connections: Array.isArray(state.connections) ? state.connections : [],
          defaults: Array.isArray(state.defaults) ? state.defaults : [],
          audit: Array.isArray(state.audit) ? state.audit : [],
          attempts: Array.isArray(state.attempts) ? state.attempts : [],
        },
      });
    }
  } else if (input.scopes !== undefined) {
    warnings.push('scopes_not_array');
  }
  const attempts = [];
  if (Array.isArray(input.attempts)) {
    for (const raw of input.attempts.slice(0, 5000)) {
      const entry = sanitizeAttemptIndexEntry(raw);
      if (entry) attempts.push(entry);
      else warnings.push('attempt_invalid');
    }
  } else if (input.attempts !== undefined) {
    warnings.push('attempts_not_array');
  }
  return {
    ok: true,
    warnings: warnings.slice(0, 100),
    state: {
      format: CONNECTION_STORE_FORMAT,
      version: CONNECTION_STORE_VERSION,
      updatedAt: iso(input.updatedAt),
      scopes,
      attempts,
    },
  };
}

/**
 * Write the document atomically: 0600 temp file in the same directory, fsync,
 * rename over the target, chmod again, best-effort directory fsync. Throws on
 * failure; the temp file is removed.
 */
export function writeConnectionStoreFile(filePath, document) {
  const sanitized = sanitizeConnectionStoreDocument(document);
  if (!sanitized.ok) throw new Error(`refusing to write an invalid connection metadata document (${sanitized.warnings.join(',')})`);
  const json = `${JSON.stringify(sanitized.state, null, 2)}\n`;
  if (Buffer.byteLength(json, 'utf8') > CONNECTION_STORE_MAX_BYTES) {
    throw new Error('connection metadata document exceeds the size limit');
  }
  const directory = dirname(filePath);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  let fd;
  try {
    fd = openSync(tmp, 'wx', CONNECTION_STORE_FILE_MODE);
    writeFileSync(fd, json, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tmp, CONNECTION_STORE_FILE_MODE);
    renameSync(tmp, filePath);
    try { chmodSync(filePath, CONNECTION_STORE_FILE_MODE); } catch { /* mode already set at create */ }
    try {
      const dirFd = openSync(directory, 'r');
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } catch { /* directory fsync is best effort */ }
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

/**
 * Read + validate the persisted document. Never throws: a missing file is an
 * empty state; a corrupt, symlinked, oversized or malformed file reports
 * `ok:false` with an empty state so the caller can start fail-safe.
 */
export function readConnectionStoreFile(filePath, { maxBytes = CONNECTION_STORE_MAX_BYTES } = {}) {
  const empty = emptyConnectionStoreDocument();
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, exists: false, state: empty, warnings: [] };
    return { ok: false, exists: false, code: 'store_unreadable', state: empty, warnings: [] };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ok: false, exists: true, code: 'store_not_regular_file', state: empty, warnings: [] };
  }
  if (stat.size === 0 || stat.size > maxBytes) {
    return { ok: false, exists: true, code: 'store_invalid_size', state: empty, warnings: [] };
  }
  let textValue;
  try { textValue = readFileSync(filePath, 'utf8'); }
  catch { return { ok: false, exists: true, code: 'store_unreadable', state: empty, warnings: [] }; }
  let parsed;
  try { parsed = JSON.parse(textValue); }
  catch { return { ok: false, exists: true, code: 'store_corrupt', state: empty, warnings: [] }; }
  const sanitized = sanitizeConnectionStoreDocument(parsed);
  if (!sanitized.ok) {
    return { ok: false, exists: true, code: 'store_invalid_format', state: empty, warnings: sanitized.warnings };
  }
  return { ok: true, exists: true, state: sanitized.state, warnings: sanitized.warnings };
}

/**
 * File-backed metadata store. `load()` is fail-safe, `save()` is atomic and
 * restricted to the current user (0600).
 */
export function createConnectionMetadataStore({ filePath, maxBytes = CONNECTION_STORE_MAX_BYTES } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new TypeError('createConnectionMetadataStore requires a filePath.');
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 64 * 1024 * 1024) {
    throw new TypeError('maxBytes must be an integer between 1024 and 67108864.');
  }
  return Object.freeze({
    filePath,
    maxBytes,
    load() { return readConnectionStoreFile(filePath, { maxBytes }); },
    save(document) { writeConnectionStoreFile(filePath, document); },
  });
}

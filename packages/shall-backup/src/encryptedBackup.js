// shall-backup/encryptedBackup.js — V7.0 C4 encrypted backup, retention and safe restore (pure).
//
// This is a self-contained, deterministic, in-memory module: it performs no
// filesystem, network, database or clock I/O by itself. Callers pass the file
// state and injected `randomBytes` / `now` for tests. The Lead wires it into
// the runtime later; nothing else in this package is modified by this slice.
//
// What it guarantees:
// - AES-256-GCM authenticated encryption; scrypt key derivation with a fresh
//   random salt and IV per real archive (injectable for deterministic tests).
// - A per-file manifest (path, sha256, size, mode, mtimeMs) is encrypted and
//   authenticated inside the archive; hashes/sizes are re-verified on restore.
// - Wrong key, corruption, tampering and truncation all fail closed with typed
//   EncryptedBackupError codes; a wrong key is cryptographically
//   indistinguishable from tampering (both surface ERR_BACKUP_AUTH_FAILED).
// - Login tokens and device secrets are excluded from ordinary backups by an
//   explicit path denylist and reported (path + rule only, never content).
// - Restore is preview → stage → commit. Current state and newer edits are
//   preserved by default; conflicts need explicit replacePaths/overwriteExisting.
// - Restored schedules, devices, approvals and in-flight writes are forced
//   inactive pending reconciliation.
// - Revocation/epoch metadata gates stale backups; revoked subjects and
//   already-published idempotency keys are suppressed even when a restore is
//   otherwise allowed.
// - The passphrase / derived key is never written into the archive, manifest,
//   results or errors. The archive only carries the scrypt salt + parameters.
//
// Limits (documented in docs/implementation/workstreams/v7-encrypted-backup.md):
// only regular files; no symlinks/directories; no per-file streaming (in-memory
// buffers, default 128 MiB payload cap); forked-file signatures and schema
// migration execution are caller responsibilities (schema compatibility is
// checked but migrations are not run).

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes as nodeRandomBytes,
  scryptSync,
} from 'node:crypto';

export const ENCRYPTED_BACKUP_FORMAT = 'shall.encrypted-backup';
export const ENCRYPTED_BACKUP_PAYLOAD_FORMAT = 'shall.encrypted-backup.payload';
export const ENCRYPTED_BACKUP_VERSION = 1;
export const ENCRYPTED_BACKUP_EXTENSION = '.shallenc';
export const ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH = 12;
export const ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES = 128 * 1024 * 1024;

const MAGIC = Buffer.from('SHALLENC1', 'ascii');
const HEADER_FORMAT = 'shall.encrypted-backup.header';
const HEADER_VERSION = 1;
const HEADER_MAX_BYTES = 4096;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Fixed v1 KDF parameters. They are stored in the (authenticated) header. */
export const ENCRYPTED_BACKUP_KDF = Object.freeze({
  name: 'scrypt', N: 16384, r: 8, p: 1, keyBytes: 32, saltBytes: 16,
});

/** Fixed v1 AEAD parameters. */
export const ENCRYPTED_BACKUP_CIPHER = Object.freeze({
  name: 'aes-256-gcm', ivBytes: 12, tagBytes: 16,
});

export const REVOCATION_EPOCH_DOMAINS = Object.freeze(['access', 'device', 'publication']);
export const RUNTIME_COLLECTIONS = Object.freeze(['schedules', 'devices', 'approvals', 'inFlightWrites']);
export const PENDING_RECONCILIATION = 'pending_reconciliation';

export const ENCRYPTED_BACKUP_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'ERR_BACKUP_INVALID_INPUT',
  WEAK_KEY: 'ERR_BACKUP_WEAK_KEY',
  KEY_LEAK: 'ERR_BACKUP_KEY_LEAK',
  TOO_LARGE: 'ERR_BACKUP_TOO_LARGE',
  MALFORMED: 'ERR_BACKUP_MALFORMED',
  TRUNCATED: 'ERR_BACKUP_TRUNCATED',
  AUTH_FAILED: 'ERR_BACKUP_AUTH_FAILED',
  INTEGRITY_FAILED: 'ERR_BACKUP_INTEGRITY_FAILED',
  UNSAFE_PATH: 'ERR_BACKUP_UNSAFE_PATH',
  DUPLICATE_PATH: 'ERR_BACKUP_DUPLICATE_PATH',
  ACCOUNT_UNVERIFIED: 'ERR_BACKUP_ACCOUNT_UNVERIFIED',
  ACCOUNT_MISMATCH: 'ERR_BACKUP_ACCOUNT_MISMATCH',
  SCHEMA_UNVERIFIED: 'ERR_BACKUP_SCHEMA_UNVERIFIED',
  SCHEMA_INCOMPATIBLE: 'ERR_BACKUP_SCHEMA_INCOMPATIBLE',
  INSUFFICIENT_SPACE: 'ERR_BACKUP_INSUFFICIENT_SPACE',
  EPOCH_STALE: 'ERR_BACKUP_EPOCH_STALE',
  REVOCATION_STALE: 'ERR_BACKUP_REVOCATION_STALE',
  SELECTION_UNKNOWN: 'ERR_BACKUP_SELECTION_UNKNOWN',
  STAGING_INVALID: 'ERR_BACKUP_STAGING_INVALID',
  STAGING_STALE: 'ERR_BACKUP_STAGING_STALE',
});

const E = ENCRYPTED_BACKUP_ERROR_CODES;

/**
 * Recovery-key handling guidance (also expanded in the workstream doc).
 * The module never stores, prints or returns the passphrase or derived key.
 */
export const ENCRYPTED_BACKUP_KEY_GUIDANCE = Object.freeze({
  summary:
    'The backup passphrase/recovery key is never stored in the archive, manifest, result or error. '
    + 'Keep it in OS-protected secret storage (macOS Keychain) or an offline copy, never beside the backup.',
  rules: Object.freeze([
    'Generate a high-entropy recovery key (at least 12 characters; prefer 32+ random bytes encoded as text).',
    'Store it in OS-protected secret storage or an offline password manager — not in the backed-up profile, a repo, chat or a log.',
    'The archive stores only an scrypt salt and parameters; losing the key makes the backup unrecoverable (there is no escrow).',
    'A wrong key and a tampered archive are indistinguishable by design: both fail with ERR_BACKUP_AUTH_FAILED.',
    'Never print, log or include the passphrase or derived key in diagnostics, telemetry, audit records or error details.',
    'Derive keys in a single-process context; the module zeroes the derived key buffer after each encrypt/decrypt.',
  ]),
  minPassphraseLength: ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH,
  kdf: 'scrypt',
  cipher: 'aes-256-gcm',
});

// ---------------------------------------------------------------------------
// Default secret-path denylist ("ordinary" backups never contain these)
// ---------------------------------------------------------------------------

/**
 * Explicit path denylist rules. Matching is case-insensitive on the POSIX
 * relative path. Patterns are deliberately conservative: a false exclusion
 * loses convenience, a false inclusion leaks a secret.
 */
export const DEFAULT_SECRET_PATH_RULES = Object.freeze([
  Object.freeze({
    id: 'secret-directory',
    description: 'directory that holds secrets, tokens, credentials, keyrings or SSH/GPG/AWS material',
    pattern: /(^|\/)(?:secrets?|tokens?|credentials?|keyrings?|keychains?|vaults?|\.ssh|\.gnupg|\.aws|\.password-store)\//i,
  }),
  Object.freeze({
    id: 'secret-file',
    description: 'file whose name is a token, secret, credential, keyring or keychain store',
    pattern: /(^|\/)(?:[^/]*[-_.])?(?:tokens?|secrets?|credentials?|keyrings?|keychains?)(?:[-_.][^/]*)?$/i,
  }),
  Object.freeze({
    id: 'private-key-file',
    description: 'private key, certificate-store, keystore or password-vault file',
    pattern: /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|keychain|keychain-db)$/i,
  }),
  Object.freeze({
    id: 'env-file',
    description: 'dotenv file (usually holds API keys and tokens)',
    pattern: /(^|\/)\.env(?:\.|$)/i,
  }),
  Object.freeze({
    id: 'ssh-private-key',
    description: 'OpenSSH private key material',
    pattern: /(^|\/)(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.|$)/i,
  }),
  Object.freeze({
    id: 'browser-session-store',
    description: 'browser cookie / login session store',
    pattern: /(^|\/)(?:cookies?|login data|web data)\.(?:sqlite3?|db|json)$/i,
  }),
  Object.freeze({
    id: 'device-secret',
    description: 'device key, secret, token or credential store',
    pattern: /(^|\/)device[-_.]?(?:keys?|secrets?|tokens?|credentials?)/i,
  }),
  Object.freeze({
    id: 'recovery-key',
    description: 'master, recovery, backup, encryption or signing key material',
    pattern: /(^|\/)(?:master|recovery|backup|encryption|signing)[-_.]?keys?(?:[-_.]|$)/i,
  }),
  Object.freeze({
    id: 'credential-store',
    description: 'login/auth/device/session state or credential store',
    pattern: /(^|\/)(?:auth|login|device|session)[-_.]?(?:state|store|data|sessions?|login)(?:[-_.]|$)/i,
  }),
]);

/** True when a relative path matches the default secret denylist. */
export function isDefaultSecretPath(path) {
  assertSafeRelativePath(path);
  return DEFAULT_SECRET_PATH_RULES.find((rule) => rule.pattern.test(path))?.id ?? null;
}

/** Minimal glob matcher for explicit exclusions: `*`, `**`, `?`. */
export function exclusionGlobMatches(glob, path) {
  if (typeof glob !== 'string' || glob.length === 0) fail(E.INVALID_INPUT, 'exclusion glob must be a non-empty string');
  assertSafeRelativePath(path);
  const anchored = glob.includes('/');
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i += 1;
        if (glob[i + 1] === '/') { i += 1; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const source = anchored ? `^${out}$` : `^(?:.*/)?${out}$`;
  return new RegExp(source).test(path);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function comparePath(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fail(code, message, details = {}) {
  throw new EncryptedBackupError(code, message, details);
}

/** Typed error for every backup/restore failure. `details` never holds key material. */
export class EncryptedBackupError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'EncryptedBackupError';
    this.code = code;
    this.details = details;
  }
}

/** Canonical JSON: object keys sorted recursively, undefined dropped. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(comparePath);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function toBuffer(value, label) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  fail(E.INVALID_INPUT, `${label} must be a Buffer, Uint8Array or string`);
}

function toBufferCopy(value) {
  return Buffer.from(value);
}

function isDateLike(value) {
  return (typeof value === 'string' && value.length > 0) || typeof value === 'number' || value instanceof Date;
}

function toEpochMs(value, label, { fallback } = {}) {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    fail(E.INVALID_INPUT, `${label} is required`);
  }
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(ms)) fail(E.INVALID_INPUT, `${label} is not a valid date`);
  return ms;
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Reject weak/absent passphrases (typed error; the value is never interpolated). */
export function assertBackupKey(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH) {
    fail(
      E.WEAK_KEY,
      `backup passphrase must be a string of at least ${ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH} characters; store it off-device`,
    );
  }
  if (passphrase.trim().length === 0) fail(E.WEAK_KEY, 'backup passphrase must not be blank');
  return passphrase;
}

/** scrypt(passphrase, salt) → 32-byte key. The caller owns (and should wipe) the buffer. */
export function deriveBackupKey(passphrase, salt) {
  assertBackupKey(passphrase);
  const saltBuf = toBuffer(salt, 'salt');
  if (saltBuf.length !== ENCRYPTED_BACKUP_KDF.saltBytes) {
    fail(E.INVALID_INPUT, `salt must be ${ENCRYPTED_BACKUP_KDF.saltBytes} bytes`);
  }
  return scryptSync(passphrase, saltBuf, ENCRYPTED_BACKUP_KDF.keyBytes, {
    N: ENCRYPTED_BACKUP_KDF.N,
    r: ENCRYPTED_BACKUP_KDF.r,
    p: ENCRYPTED_BACKUP_KDF.p,
    maxmem: SCRYPT_MAXMEM,
  });
}

// ---------------------------------------------------------------------------
// Paths and file normalization
// ---------------------------------------------------------------------------

/** Only safe relative POSIX paths: no absolute paths, `..`, backslashes, NUL or drive prefixes. */
export function assertSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0) fail(E.INVALID_INPUT, 'file path must be a non-empty string');
  if (path.includes('\0') || path.includes('\\') || path.startsWith('/')) {
    fail(E.UNSAFE_PATH, `unsafe file path rejected: ${JSON.stringify(path)}`, { path });
  }
  if (/^[A-Za-z]:/.test(path)) fail(E.UNSAFE_PATH, `unsafe drive-prefixed path rejected: ${JSON.stringify(path)}`, { path });
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    fail(E.UNSAFE_PATH, `unsafe file path rejected (empty/. /.. segment): ${JSON.stringify(path)}`, { path });
  }
  return path;
}

function normalizeMode(mode, path) {
  if (mode === undefined) return 0o600;
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
    fail(E.INVALID_INPUT, `file mode must be an integer 0..0o7777: ${path}`, { path });
  }
  return mode;
}

function normalizeMtimeMs(mtimeMs, path) {
  if (mtimeMs === undefined) return 0;
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs) || mtimeMs < 0) {
    fail(E.INVALID_INPUT, `file mtimeMs must be a finite non-negative number: ${path}`, { path });
  }
  return mtimeMs;
}

/** Validate raw file entry shapes/paths without touching bytes. */
function validateRawFileEntries(files, label) {
  if (!Array.isArray(files)) fail(E.INVALID_INPUT, `${label} must be an array`);
  const seen = new Set();
  return files.map((entry, index) => {
    if (!isPlainObject(entry)) fail(E.INVALID_INPUT, `${label}[${index}] must be an object`);
    if (entry.type !== undefined && entry.type !== 'file') {
      fail(E.UNSAFE_PATH, `${label}[${index}] is not a regular file; only regular files are supported`, { type: String(entry.type) });
    }
    if (entry.symlink === true || entry.linkTarget !== undefined) {
      fail(E.UNSAFE_PATH, `${label}[${index}] is a symlink; symlinks are rejected`);
    }
    const path = assertSafeRelativePath(entry.path);
    if (seen.has(path)) fail(E.DUPLICATE_PATH, `duplicate path in ${label}: ${path}`, { path });
    seen.add(path);
    return { entry, path };
  });
}

/**
 * Normalize a file list into sorted, hash-bearing records.
 * Returns `{ files, totalBytes }`; records carry Buffer `bytes`.
 */
export function normalizeFileEntries(files, { label = 'files', maxBytes = ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES } = {}) {
  const validated = validateRawFileEntries(files, label);
  const out = [];
  let totalBytes = 0;
  for (const { entry, path } of validated) {
    if (entry.bytes === undefined) fail(E.INVALID_INPUT, `${label} entry is missing bytes: ${path}`, { path });
    const bytes = toBuffer(entry.bytes, `${label} bytes for ${path}`);
    if (Number.isFinite(maxBytes) && totalBytes + bytes.length > maxBytes) {
      fail(E.TOO_LARGE, `${label} exceed the ${maxBytes} byte backup payload limit`);
    }
    totalBytes += bytes.length;
    out.push({
      path,
      bytes,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      mode: normalizeMode(entry.mode, path),
      mtimeMs: normalizeMtimeMs(entry.mtimeMs, path),
    });
  }
  out.sort((a, b) => comparePath(a.path, b.path));
  return { files: out, totalBytes };
}

function cloneFileRecord(file) {
  return {
    path: file.path,
    bytes: toBufferCopy(file.bytes),
    size: file.size,
    sha256: file.sha256,
    mode: file.mode,
    mtimeMs: file.mtimeMs,
  };
}

function fileManifestEntry(file) {
  return { path: file.path, size: file.size, sha256: file.sha256, mode: file.mode, mtimeMs: file.mtimeMs };
}

/** Stable content fingerprint of an in-memory file list (path + sha + mode + mtime). */
export function fingerprintFileState(files = []) {
  const { files: normalized } = normalizeFileEntries(files, { label: 'current', maxBytes: Infinity });
  const hash = createHash('sha256');
  for (const file of normalized) {
    hash.update(file.path);
    hash.update('\0');
    hash.update(file.sha256);
    hash.update('\0');
    hash.update(String(file.mode));
    hash.update('\0');
    hash.update(String(file.mtimeMs));
    hash.update('\n');
  }
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------
// File exclusions
// ---------------------------------------------------------------------------

/**
 * Split raw file entries into included entries and a sorted exclusion report.
 * By default every `DEFAULT_SECRET_PATH_RULES` match is excluded. Only an
 * explicit `includeSecretPaths: true` disables that denylist.
 */
export function applySecretExclusions(files, { excludeGlobs = [], includeSecretPaths = false } = {}) {
  if (!Array.isArray(excludeGlobs)) fail(E.INVALID_INPUT, 'excludeGlobs must be an array of glob strings');
  const validGlobs = excludeGlobs.map((glob) => {
    if (typeof glob !== 'string' || glob.length === 0) fail(E.INVALID_INPUT, 'excludeGlobs entries must be non-empty strings');
    return glob;
  });
  const validated = validateRawFileEntries(files, 'files');
  const included = [];
  const excluded = [];
  for (const { entry, path } of validated) {
    if (!includeSecretPaths) {
      const ruleId = DEFAULT_SECRET_PATH_RULES.find((rule) => rule.pattern.test(path))?.id ?? null;
      if (ruleId) {
        excluded.push({ path, reason: 'default-secret-denylist', rule: ruleId });
        continue;
      }
    }
    const glob = validGlobs.find((candidate) => exclusionGlobMatches(candidate, path));
    if (glob !== undefined) {
      excluded.push({ path, reason: 'explicit-exclusion', rule: glob });
      continue;
    }
    included.push(entry);
  }
  excluded.sort((a, b) => comparePath(a.path, b.path));
  return { included, excluded };
}

// ---------------------------------------------------------------------------
// Runtime state: sanitization and inactive-pending-reconciliation planning
// ---------------------------------------------------------------------------

const SECRET_FIELD_NAMES = new Set([
  'token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passphrase', 'passphrases',
  'authorization', 'cookie', 'cookies', 'verifier', 'apikey', 'apikeys', 'clientsecret',
  'privatekey', 'privatekeys', 'credential', 'credentials', 'credentialstore',
  'refreshtoken', 'refreshtokens', 'accesstoken', 'accesstokens', 'logintoken', 'logintokens',
  'sessiontoken', 'sessiontokens', 'devicetoken', 'devicetokens', 'devicesecret', 'devicesecrets',
  'devicekey', 'devicekeys', 'signingkey', 'signingkeys', 'encryptionkey', 'encryptionkeys',
  'masterkey', 'masterkeys', 'recoverykey', 'recoverykeys', 'backupkey', 'backupkeys',
  'sessionkey', 'sessionkeys', 'authkey', 'authkeys', 'secretkey', 'secretkeys', 'sessionid',
  'session', 'keychain', 'keytar', 'bearertoken', 'oauthtoken', 'csrftoken',
]);

function keyParts(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Field names that look like secret material inside structured runtime records. */
export function isSecretLikeFieldName(name) {
  const normalized = String(name).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (SECRET_FIELD_NAMES.has(normalized)) return true;
  return keyParts(name).some((part) => [
    'token', 'tokens', 'secret', 'secrets', 'password', 'passphrase', 'authorization',
    'cookie', 'cookies', 'verifier', 'apikey', 'clientsecret', 'credential', 'credentials',
  ].includes(part));
}

function normalizeRuntimeInput(runtime) {
  if (runtime === undefined || runtime === null) {
    return { schedules: [], devices: [], approvals: [], inFlightWrites: [] };
  }
  if (!isPlainObject(runtime)) fail(E.INVALID_INPUT, 'runtime must be an object');
  for (const key of Object.keys(runtime)) {
    if (!RUNTIME_COLLECTIONS.includes(key)) fail(E.INVALID_INPUT, `unknown runtime collection: ${key}`);
  }
  const out = {};
  for (const key of RUNTIME_COLLECTIONS) {
    const list = runtime[key] ?? [];
    if (!Array.isArray(list)) fail(E.INVALID_INPUT, `runtime.${key} must be an array`);
    list.forEach((record, index) => {
      if (!isPlainObject(record)) fail(E.INVALID_INPUT, `runtime.${key}[${index}] must be an object`);
    });
    out[key] = list;
  }
  return out;
}

function sanitizeRuntimeValue(value, path, exclusions) {
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeRuntimeValue(item, `${path}[${index}]`, exclusions));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (isSecretLikeFieldName(key)) {
        exclusions.push({ path: `${path}.${key}`, field: key, reason: 'runtime-secret-field' });
        continue;
      }
      out[key] = sanitizeRuntimeValue(child, `${path}.${key}`, exclusions);
    }
    return out;
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  fail(E.INVALID_INPUT, `runtime contains a non-JSON value at ${path}`);
}

/** Strip secret-like fields from runtime collections and report their paths (never values). */
export function sanitizeRuntime(runtime) {
  const normalized = normalizeRuntimeInput(runtime);
  const exclusions = [];
  const out = {};
  for (const collection of RUNTIME_COLLECTIONS) {
    out[collection] = normalized[collection].map((record, index) => (
      sanitizeRuntimeValue(record, `runtime.${collection}[${index}]`, exclusions)
    ));
  }
  return { runtime: out, exclusions };
}

// ---------------------------------------------------------------------------
// Security metadata (revocation / epoch / publication) and gate
// ---------------------------------------------------------------------------

function normalizeRevocations(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) fail(E.INVALID_INPUT, 'security.revoked must be an array');
  const seen = new Set();
  const out = list.map((raw, index) => {
    let entry;
    if (typeof raw === 'string' && raw.length > 0) entry = { id: raw, subject: raw };
    else if (isPlainObject(raw)) {
      if (typeof raw.id !== 'string' || raw.id.length === 0) {
        fail(E.INVALID_INPUT, `security.revoked[${index}].id must be a non-empty string`);
      }
      const subject = raw.subject === undefined ? raw.id : raw.subject;
      if (typeof subject !== 'string' || subject.length === 0) {
        fail(E.INVALID_INPUT, `security.revoked[${index}].subject must be a non-empty string`);
      }
      entry = { id: raw.id, subject };
      if (raw.revokedAt !== undefined) {
        if (!isDateLike(raw.revokedAt)) fail(E.INVALID_INPUT, `security.revoked[${index}].revokedAt must be a date string or number`);
        entry.revokedAt = typeof raw.revokedAt === 'number' ? new Date(raw.revokedAt).toISOString() : String(raw.revokedAt);
      }
    } else fail(E.INVALID_INPUT, `security.revoked[${index}] must be a string or object`);
    if (seen.has(entry.id)) fail(E.INVALID_INPUT, `duplicate revocation id: ${entry.id}`);
    seen.add(entry.id);
    return entry;
  });
  out.sort((a, b) => comparePath(a.id, b.id));
  return out;
}

function normalizePublished(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) fail(E.INVALID_INPUT, 'security.published must be an array');
  const seen = new Set();
  const out = list.map((raw, index) => {
    let entry;
    if (typeof raw === 'string' && raw.length > 0) entry = { key: raw };
    else if (isPlainObject(raw)) {
      if (typeof raw.key !== 'string' || raw.key.length === 0) {
        fail(E.INVALID_INPUT, `security.published[${index}].key must be a non-empty string`);
      }
      entry = { key: raw.key };
      if (raw.at !== undefined) {
        if (!isDateLike(raw.at)) fail(E.INVALID_INPUT, `security.published[${index}].at must be a date string or number`);
        entry.at = typeof raw.at === 'number' ? new Date(raw.at).toISOString() : String(raw.at);
      }
    } else fail(E.INVALID_INPUT, `security.published[${index}] must be a string or object`);
    if (seen.has(entry.key)) fail(E.INVALID_INPUT, `duplicate published key: ${entry.key}`);
    seen.add(entry.key);
    return entry;
  });
  out.sort((a, b) => comparePath(a.key, b.key));
  return out;
}

/** Normalize and validate `security` metadata. Unknown domains/fields are rejected (fail closed). */
export function normalizeSecurityMetadata(security) {
  const input = security === undefined || security === null ? {} : security;
  if (!isPlainObject(input)) fail(E.INVALID_INPUT, 'security must be an object');
  const allowed = ['epochs', 'revoked', 'published'];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) fail(E.INVALID_INPUT, `unknown security field: ${key}`);
  }
  const epochsIn = input.epochs ?? {};
  if (!isPlainObject(epochsIn)) fail(E.INVALID_INPUT, 'security.epochs must be an object');
  for (const key of Object.keys(epochsIn)) {
    if (!REVOCATION_EPOCH_DOMAINS.includes(key)) fail(E.INVALID_INPUT, `unknown security epoch domain: ${key}`);
  }
  const epochs = {};
  for (const domain of REVOCATION_EPOCH_DOMAINS) {
    const value = epochsIn[domain] ?? 0;
    if (!Number.isSafeInteger(value) || value < 0) {
      fail(E.INVALID_INPUT, `security.epochs.${domain} must be a non-negative safe integer`);
    }
    epochs[domain] = value;
  }
  return {
    epochs,
    revoked: normalizeRevocations(input.revoked),
    published: normalizePublished(input.published),
  };
}

/**
 * Compare backup security metadata with the current security state.
 * Any current epoch ahead of the backup, or any current revocation unknown to
 * the backup, blocks the restore (fail closed). There is no override flag.
 */
export function evaluateRestoreSecurityGate({ backupSecurity, currentSecurity } = {}) {
  const backup = normalizeSecurityMetadata(backupSecurity);
  const current = normalizeSecurityMetadata(currentSecurity);
  const issues = [];
  for (const domain of REVOCATION_EPOCH_DOMAINS) {
    if (current.epochs[domain] > backup.epochs[domain]) {
      issues.push({
        code: E.EPOCH_STALE,
        message: `backup ${domain} epoch ${backup.epochs[domain]} is older than current epoch ${current.epochs[domain]}; refusing to restore stale security state`,
        details: { domain, backupEpoch: backup.epochs[domain], currentEpoch: current.epochs[domain] },
      });
    }
  }
  const knownRevocations = new Set(backup.revoked.map((entry) => entry.id));
  for (const revocation of current.revoked) {
    if (!knownRevocations.has(revocation.id)) {
      issues.push({
        code: E.REVOCATION_STALE,
        message: `current revocation ${revocation.id} (subject ${revocation.subject}) is not known to the backup; refusing to restore it`,
        details: { revocationId: revocation.id, subject: revocation.subject },
      });
    }
  }
  const revokedSubjects = [...new Set([
    ...backup.revoked.map((entry) => entry.subject),
    ...current.revoked.map((entry) => entry.subject),
  ])].sort(comparePath);
  const publishedKeys = current.published.map((entry) => entry.key).sort(comparePath);
  return {
    ok: issues.length === 0,
    issues,
    revokedSubjects,
    publishedKeys,
    backupEpochs: backup.epochs,
    currentEpochs: current.epochs,
  };
}

function recordSubjectIds(collection, record) {
  const ids = [];
  for (const field of ['subjectId', 'ownerId', 'deviceId', 'userId', 'principalId', 'accountId']) {
    if (typeof record[field] === 'string' && record[field].length > 0) ids.push(record[field]);
  }
  if (collection === 'devices' && typeof record.id === 'string' && record.id.length > 0) ids.push(record.id);
  return ids;
}

function wasExplicitlyRevoked(record) {
  return record.state === 'revoked'
    || record.status === 'revoked'
    || (record.revokedAt !== undefined && record.revokedAt !== null && record.revokedAt !== '');
}

/**
 * Force restored runtime records inactive pending reconciliation. Records whose
 * subject is revoked (in either backup or current metadata) are restored as
 * `revoked`; in-flight writes whose idempotency/publication key was already
 * published are dropped (`dropped_replay`) and can never replay.
 */
export function planRuntimeRestore(runtime, { backupSecurity, currentSecurity } = {}) {
  const normalized = normalizeRuntimeInput(runtime);
  const backup = normalizeSecurityMetadata(backupSecurity);
  const current = normalizeSecurityMetadata(currentSecurity);
  const revokedSubjects = new Set([
    ...backup.revoked.map((entry) => entry.subject),
    ...current.revoked.map((entry) => entry.subject),
  ]);
  const publishedKeys = new Set(current.published.map((entry) => entry.key));
  const out = { schedules: [], devices: [], approvals: [], inFlightWrites: [] };
  const suppressed = { revoked: [], replay: [] };
  const refused = { revoked: 0, replay: 0 };

  for (const collection of RUNTIME_COLLECTIONS) {
    for (const original of normalized[collection]) {
      const record = jsonClone(original);
      const id = typeof record.id === 'string' ? record.id : null;
      const revokedSubjectsForRecord = recordSubjectIds(collection, record);
      const revokedBy = revokedSubjectsForRecord.find((subject) => revokedSubjects.has(subject)) ?? null;
      const revoked = revokedBy !== null || wasExplicitlyRevoked(record);

      let replay = false;
      let replayKey = null;
      if (collection === 'inFlightWrites') {
        const candidate = typeof record.idempotencyKey === 'string' && record.idempotencyKey.length > 0
          ? record.idempotencyKey
          : (typeof record.publicationKey === 'string' && record.publicationKey.length > 0 ? record.publicationKey : null);
        if (candidate !== null && publishedKeys.has(candidate)) {
          replay = true;
          replayKey = candidate;
        }
      }

      const state = revoked ? 'revoked' : replay ? 'dropped_replay' : PENDING_RECONCILIATION;
      record.state = state;
      record.active = false;
      record.pendingReconciliation = true;

      if (collection === 'schedules') {
        record.enabled = false;
        record.nextRunAt = null;
      } else if (collection === 'devices') {
        record.trusted = false;
        record.enabled = false;
      } else if (collection === 'approvals') {
        record.effective = false;
        record.effectiveAt = null;
        record.requiresReapproval = !revoked;
      } else if (collection === 'inFlightWrites') {
        record.inFlight = false;
        record.replayable = false;
      }

      out[collection].push(record);
      if (revoked) {
        refused.revoked += 1;
        suppressed.revoked.push({ collection, id, subject: revokedBy, state });
      }
      if (replay) {
        refused.replay += 1;
        suppressed.replay.push({ collection, id, idempotencyKey: replayKey, state: revoked ? 'revoked' : 'dropped_replay' });
      }
    }
  }

  return {
    runtime: out,
    suppressed,
    counts: {
      schedules: out.schedules.length,
      devices: out.devices.length,
      approvals: out.approvals.length,
      inFlightWrites: out.inFlightWrites.length,
    },
    refused,
    allInactive: true,
    requiresReconciliation: true,
  };
}

// ---------------------------------------------------------------------------
// Archive envelope (binary): magic | 4-byte header length | header JSON |
//                              ciphertext | 16-byte GCM tag
// AAD = magic through the end of the header, so every header field is bound
// to the authentication tag.
// ---------------------------------------------------------------------------

function decodeBase64Strict(value, expectedBytes, label) {
  if (typeof value !== 'string') fail(E.MALFORMED, `encrypted backup ${label} is not valid base64`);
  if (value.length === 0) {
    if (expectedBytes === undefined || expectedBytes === 0) return Buffer.alloc(0);
    fail(E.MALFORMED, `encrypted backup ${label} must be ${expectedBytes} bytes`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail(E.MALFORMED, `encrypted backup ${label} is not valid base64`);
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) fail(E.MALFORMED, `encrypted backup ${label} is not canonical base64`);
  if (expectedBytes !== undefined && buf.length !== expectedBytes) {
    fail(E.MALFORMED, `encrypted backup ${label} must be ${expectedBytes} bytes`);
  }
  return buf;
}

function validateHeader(header) {
  if (!isPlainObject(header)) fail(E.MALFORMED, 'encrypted backup header must be an object');
  const allowed = ['format', 'version', 'cipher', 'kdf', 'iv', 'tagBytes', 'payloadBytes'];
  for (const key of Object.keys(header)) {
    if (!allowed.includes(key)) fail(E.MALFORMED, `unexpected encrypted backup header field: ${key}`);
  }
  if (header.format !== HEADER_FORMAT || header.version !== HEADER_VERSION) {
    fail(E.MALFORMED, 'encrypted backup header has an unsupported format or version');
  }
  if (header.cipher !== ENCRYPTED_BACKUP_CIPHER.name) {
    fail(E.MALFORMED, 'encrypted backup header names an unsupported cipher');
  }
  if (!isPlainObject(header.kdf)) fail(E.MALFORMED, 'encrypted backup header is missing KDF parameters');
  const kdf = header.kdf;
  const kdfKeys = ['name', 'N', 'r', 'p', 'keyBytes', 'salt'];
  for (const key of Object.keys(kdf)) if (!kdfKeys.includes(key)) fail(E.MALFORMED, `unexpected KDF parameter: ${key}`);
  if (
    kdf.name !== ENCRYPTED_BACKUP_KDF.name
    || kdf.N !== ENCRYPTED_BACKUP_KDF.N
    || kdf.r !== ENCRYPTED_BACKUP_KDF.r
    || kdf.p !== ENCRYPTED_BACKUP_KDF.p
    || kdf.keyBytes !== ENCRYPTED_BACKUP_KDF.keyBytes
  ) {
    fail(E.MALFORMED, 'encrypted backup uses unsupported KDF parameters');
  }
  const salt = decodeBase64Strict(kdf.salt, ENCRYPTED_BACKUP_KDF.saltBytes, 'salt');
  const iv = decodeBase64Strict(header.iv, ENCRYPTED_BACKUP_CIPHER.ivBytes, 'iv');
  if (header.tagBytes !== ENCRYPTED_BACKUP_CIPHER.tagBytes) fail(E.MALFORMED, 'encrypted backup tag length is unsupported');
  if (!Number.isSafeInteger(header.payloadBytes) || header.payloadBytes < 0) {
    fail(E.MALFORMED, 'encrypted backup header has an invalid payload length');
  }
  return { salt, iv };
}

function parseEnvelope(archive, { maxBytes = ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES } = {}) {
  let buf;
  if (Buffer.isBuffer(archive)) buf = archive;
  else if (archive instanceof Uint8Array) buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  else fail(E.INVALID_INPUT, 'archive must be a Buffer or Uint8Array');

  if (buf.length < MAGIC.length || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    fail(E.MALFORMED, 'not an encrypted shall backup archive (bad magic)');
  }
  if (buf.length < MAGIC.length + 4) fail(E.TRUNCATED, 'encrypted backup archive is truncated (missing header length)');
  const headerLen = buf.readUInt32BE(MAGIC.length);
  const headerStart = MAGIC.length + 4;
  if (headerLen === 0 || headerLen > HEADER_MAX_BYTES) fail(E.MALFORMED, 'encrypted backup header length is invalid');
  if (buf.length < headerStart + headerLen) fail(E.TRUNCATED, 'encrypted backup archive is truncated (incomplete header)');
  const headerBytes = buf.subarray(headerStart, headerStart + headerLen);
  let header;
  try { header = JSON.parse(headerBytes.toString('utf8')); } catch { fail(E.MALFORMED, 'encrypted backup header is not valid JSON'); }
  const { salt, iv } = validateHeader(header);
  const expected = headerStart + headerLen + header.payloadBytes + header.tagBytes;
  if (buf.length < expected) {
    fail(E.TRUNCATED, `encrypted backup archive is truncated: expected ${expected} bytes, got ${buf.length}`, {
      expectedBytes: expected, actualBytes: buf.length,
    });
  }
  if (buf.length > expected) {
    fail(E.MALFORMED, `encrypted backup archive has ${buf.length - expected} unexpected trailing byte(s)`);
  }
  if (Number.isFinite(maxBytes) && header.payloadBytes > maxBytes) {
    fail(E.TOO_LARGE, `encrypted backup payload exceeds the ${maxBytes} byte limit`);
  }
  const aad = buf.subarray(0, headerStart + headerLen);
  const ciphertext = buf.subarray(headerStart + headerLen, headerStart + headerLen + header.payloadBytes);
  const tag = buf.subarray(headerStart + headerLen + header.payloadBytes, expected);
  return { aad, header, salt, iv, ciphertext, tag };
}

function sealPayload(plaintext, passphrase, randomBytes) {
  const salt = toBuffer(randomBytes(ENCRYPTED_BACKUP_KDF.saltBytes), 'random salt');
  const iv = toBuffer(randomBytes(ENCRYPTED_BACKUP_CIPHER.ivBytes), 'random iv');
  if (salt.length !== ENCRYPTED_BACKUP_KDF.saltBytes) fail(E.INVALID_INPUT, 'randomBytes did not return the requested salt length');
  if (iv.length !== ENCRYPTED_BACKUP_CIPHER.ivBytes) fail(E.INVALID_INPUT, 'randomBytes did not return the requested iv length');

  const header = {
    format: HEADER_FORMAT,
    version: HEADER_VERSION,
    cipher: ENCRYPTED_BACKUP_CIPHER.name,
    kdf: {
      name: ENCRYPTED_BACKUP_KDF.name,
      N: ENCRYPTED_BACKUP_KDF.N,
      r: ENCRYPTED_BACKUP_KDF.r,
      p: ENCRYPTED_BACKUP_KDF.p,
      keyBytes: ENCRYPTED_BACKUP_KDF.keyBytes,
      salt: Buffer.from(salt).toString('base64'),
    },
    iv: Buffer.from(iv).toString('base64'),
    tagBytes: ENCRYPTED_BACKUP_CIPHER.tagBytes,
    payloadBytes: plaintext.length,
  };
  const headerBytes = Buffer.from(canonicalJson(header), 'utf8');
  const headerLen = Buffer.alloc(4);
  headerLen.writeUInt32BE(headerBytes.length, 0);
  const aad = Buffer.concat([MAGIC, headerLen, headerBytes]);

  const key = deriveBackupKey(passphrase, salt);
  try {
    const cipher = createCipheriv(ENCRYPTED_BACKUP_CIPHER.name, key, iv, { authTagLength: ENCRYPTED_BACKUP_CIPHER.tagBytes });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([aad, ciphertext, tag]);
  } finally {
    key.fill(0);
  }
}

// ---------------------------------------------------------------------------
// Payload validation / manifest derivation
// ---------------------------------------------------------------------------

function validateExcludedReport(excluded) {
  if (!Array.isArray(excluded)) fail(E.MALFORMED, 'encrypted backup exclusion report is invalid');
  return excluded.map((entry, index) => {
    if (!isPlainObject(entry) || typeof entry.path !== 'string' || typeof entry.reason !== 'string') {
      fail(E.MALFORMED, `encrypted backup exclusion report entry ${index} is invalid`);
    }
    assertSafeRelativePath(entry.path);
    if (entry.rule !== undefined && typeof entry.rule !== 'string') {
      fail(E.MALFORMED, `encrypted backup exclusion report entry ${index} has an invalid rule`);
    }
    return entry.rule === undefined
      ? { path: entry.path, reason: entry.reason }
      : { path: entry.path, reason: entry.reason, rule: entry.rule };
  });
}

function validateRuntimeExcludedFields(fields) {
  if (fields === undefined || fields === null) return [];
  if (!Array.isArray(fields)) fail(E.MALFORMED, 'encrypted backup runtime exclusion report is invalid');
  return fields.map((entry, index) => {
    if (!isPlainObject(entry) || typeof entry.path !== 'string' || typeof entry.field !== 'string') {
      fail(E.MALFORMED, `encrypted backup runtime exclusion report entry ${index} is invalid`);
    }
    return {
      path: entry.path, field: entry.field, reason: typeof entry.reason === 'string' ? entry.reason : 'runtime-secret-field',
    };
  });
}

function normalizeOptionalObject(value, label) {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) fail(E.INVALID_INPUT, `${label} must be an object`);
  return jsonClone(value);
}

function buildManifest({ backupId, createdAt, app, accountId, schema, files, excluded, runtimeExcludedFields, runtime, security }) {
  const runtimeCounts = {};
  for (const collection of RUNTIME_COLLECTIONS) runtimeCounts[collection] = runtime[collection].length;
  const manifestFiles = files.map(fileManifestEntry);
  return {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    backupId,
    createdAt,
    app: app ?? null,
    accountId: accountId ?? null,
    schema: schema ?? null,
    files: manifestFiles,
    excluded,
    runtimeExcludedFields,
    counts: {
      files: manifestFiles.length,
      bytes: manifestFiles.reduce((sum, file) => sum + file.size, 0),
      excludedFiles: excluded.length,
      excludedRuntimeFields: runtimeExcludedFields.length,
    },
    runtimeCounts,
    security,
  };
}

function parseDecryptedPayload(plaintext) {
  let payload;
  try { payload = JSON.parse(plaintext.toString('utf8')); } catch { fail(E.INTEGRITY_FAILED, 'decrypted backup payload is not valid JSON'); }
  if (!isPlainObject(payload)) fail(E.MALFORMED, 'encrypted backup payload must be an object');
  if (payload.format !== ENCRYPTED_BACKUP_PAYLOAD_FORMAT || payload.version !== ENCRYPTED_BACKUP_VERSION) {
    fail(E.MALFORMED, 'encrypted backup payload has an unsupported format or version');
  }
  if (typeof payload.backupId !== 'string' || payload.backupId.length === 0) fail(E.MALFORMED, 'encrypted backup payload has no backup id');
  if (typeof payload.createdAt !== 'string' || !Number.isFinite(Date.parse(payload.createdAt))) {
    fail(E.MALFORMED, 'encrypted backup payload has an invalid createdAt');
  }
  if (!Array.isArray(payload.files)) fail(E.MALFORMED, 'encrypted backup payload files must be an array');

  const seen = new Set();
  const files = payload.files.map((entry, index) => {
    if (!isPlainObject(entry)) fail(E.MALFORMED, `encrypted backup file entry ${index} is invalid`);
    const path = assertSafeRelativePath(entry.path);
    if (seen.has(path)) fail(E.DUPLICATE_PATH, `duplicate path in encrypted backup payload: ${path}`, { path });
    seen.add(path);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) fail(E.MALFORMED, `encrypted backup file size is invalid: ${path}`);
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      fail(E.MALFORMED, `encrypted backup file digest is invalid: ${path}`);
    }
    const bytes = decodeBase64Strict(entry.base64, undefined, `file bytes for ${path}`);
    if (bytes.length !== entry.size) {
      fail(E.INTEGRITY_FAILED, `backup file size mismatch for ${path}`, { path, expected: entry.size, actual: bytes.length });
    }
    if (sha256Hex(bytes) !== entry.sha256) {
      fail(E.INTEGRITY_FAILED, `backup file sha256 mismatch for ${path}`, { path });
    }
    return {
      path,
      bytes,
      size: entry.size,
      sha256: entry.sha256,
      mode: normalizeMode(entry.mode, path),
      mtimeMs: normalizeMtimeMs(entry.mtimeMs, path),
    };
  });
  files.sort((a, b) => comparePath(a.path, b.path));

  const excluded = validateExcludedReport(payload.excluded);
  const runtimeExcludedFields = validateRuntimeExcludedFields(payload.runtimeExcludedFields);
  const runtime = normalizeRuntimeInput(payload.runtime);
  const security = normalizeSecurityMetadata(payload.security);

  const accountId = payload.accountId ?? null;
  if (accountId !== null && (typeof accountId !== 'string' || accountId.length === 0)) {
    fail(E.MALFORMED, 'encrypted backup accountId must be a non-empty string when present');
  }
  const schema = payload.schema ?? null;
  if (schema !== null) {
    if (!isPlainObject(schema) || !Number.isSafeInteger(schema.version) || schema.version < 0) {
      fail(E.MALFORMED, 'encrypted backup schema metadata is invalid');
    }
  }
  const app = payload.app ?? null;
  if (app !== null && !isPlainObject(app)) fail(E.MALFORMED, 'encrypted backup app metadata is invalid');

  const manifest = buildManifest({
    backupId: payload.backupId,
    createdAt: payload.createdAt,
    app,
    accountId,
    schema,
    files,
    excluded,
    runtimeExcludedFields,
    runtime,
    security,
  });
  return {
    backupId: payload.backupId,
    createdAt: payload.createdAt,
    app,
    accountId,
    schema,
    files,
    excluded,
    runtimeExcludedFields,
    runtime,
    security,
    manifest,
  };
}

/**
 * Decrypt, authenticate and verify an archive. Throws typed errors:
 * ERR_BACKUP_MALFORMED, ERR_BACKUP_TRUNCATED, ERR_BACKUP_AUTH_FAILED,
 * ERR_BACKUP_INTEGRITY_FAILED, ERR_BACKUP_UNSAFE_PATH, ERR_BACKUP_TOO_LARGE.
 */
export function decryptEncryptedBackup(archive, passphrase, { maxBytes = ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES } = {}) {
  assertBackupKey(passphrase);
  const envelope = parseEnvelope(archive, { maxBytes });
  const key = deriveBackupKey(passphrase, envelope.salt);
  let plaintext;
  try {
    const decipher = createDecipheriv(
      ENCRYPTED_BACKUP_CIPHER.name, key, envelope.iv, { authTagLength: ENCRYPTED_BACKUP_CIPHER.tagBytes },
    );
    decipher.setAAD(envelope.aad);
    decipher.setAuthTag(envelope.tag);
    plaintext = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);
  } catch {
    fail(E.AUTH_FAILED, 'encrypted backup authentication failed (wrong key, corrupted, or tampered archive)');
  } finally {
    key.fill(0);
  }
  return parseDecryptedPayload(plaintext);
}

/** Verify an archive without restoring. Returns `{ ok: true, manifest, ... }`. */
export function verifyEncryptedBackup(archive, passphrase, options = {}) {
  const decrypted = decryptEncryptedBackup(archive, passphrase, options);
  const bytes = Buffer.isBuffer(archive) ? archive : Buffer.from(archive);
  return {
    ok: true,
    id: decrypted.backupId,
    createdAt: decrypted.createdAt,
    archiveBytes: bytes.length,
    fileCount: decrypted.files.length,
    totalBytes: decrypted.manifest.counts.bytes,
    excludedCount: decrypted.excluded.length,
    runtimeCounts: decrypted.manifest.runtimeCounts,
    manifest: decrypted.manifest,
  };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

function validateBackupId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(value)) {
    fail(E.INVALID_INPUT, 'backupId must be 1..200 chars of [A-Za-z0-9._:-]');
  }
  return value;
}

function validateAccountId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0) fail(E.INVALID_INPUT, 'accountId must be a non-empty string');
  return value;
}

function validateSchemaMetadata(value) {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value) || !Number.isSafeInteger(value.version) || value.version < 0) {
    fail(E.INVALID_INPUT, 'schema must be an object with a non-negative integer version');
  }
  return jsonClone(value);
}

/**
 * Create an encrypted backup archive.
 *
 * @param {object} input
 * @param {Array<{path:string, bytes:Buffer|Uint8Array|string, mode?:number, mtimeMs?:number}>} input.files
 * @param {string} input.passphrase recovery key / passphrase (never stored)
 * @param {Date|string|number} [input.now] injectable clock
 * @param {(n:number)=>Buffer|Uint8Array} [input.randomBytes] injectable randomness (default crypto.randomBytes)
 * @param {object} [input.runtime] { schedules, devices, approvals, inFlightWrites }
 * @param {object} [input.security] { epochs, revoked, published }
 * @param {string} [input.accountId] account ownership tag for restore verification
 * @param {object} [input.schema] { version, ... } for restore compatibility checks
 * @param {object} [input.app] { name, version }
 * @param {string} [input.backupId] optional explicit id
 * @param {string[]} [input.excludeGlobs] explicit additional exclusions (glob)
 * @param {boolean} [input.includeSecretPaths=false] explicit opt-in to include denylisted paths
 * @returns {{archive: Buffer, id: string, createdAt: string, archiveSha256: string, bytes: number, manifest: object}}
 */
export function createEncryptedBackup(input = {}) {
  if (!isPlainObject(input)) fail(E.INVALID_INPUT, 'createEncryptedBackup expects an input object');
  const {
    files = [], passphrase, now, randomBytes = nodeRandomBytes, runtime, security,
    accountId, schema, app, backupId, excludeGlobs = [], includeSecretPaths = false,
    maxBytes = ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES,
  } = input;
  assertBackupKey(passphrase);
  if (typeof randomBytes !== 'function') fail(E.INVALID_INPUT, 'randomBytes must be a function');
  if (typeof includeSecretPaths !== 'boolean') fail(E.INVALID_INPUT, 'includeSecretPaths must be a boolean');
  if (!Number.isFinite(maxBytes) && maxBytes !== Infinity) fail(E.INVALID_INPUT, 'maxBytes must be a finite number');

  const validatedRaw = validateRawFileEntries(files, 'files');
  const { included, excluded } = applySecretExclusions(validatedRaw.map(({ entry }) => entry), {
    excludeGlobs, includeSecretPaths,
  });
  const normalized = normalizeFileEntries(included, { label: 'files', maxBytes });
  const { runtime: sanitizedRuntime, exclusions: runtimeExcludedFields } = sanitizeRuntime(runtime);
  const normalizedSecurity = normalizeSecurityMetadata(security);
  const account = validateAccountId(accountId);
  const schemaMeta = validateSchemaMetadata(schema);
  const appMeta = normalizeOptionalObject(app, 'app');
  const explicitId = validateBackupId(backupId);
  const nowMs = toEpochMs(now, 'now', { fallback: Date.now() });
  const createdAt = new Date(nowMs).toISOString();

  const fileManifest = normalized.files.map(fileManifestEntry);
  const id = explicitId ?? `enc_${createHash('sha256')
    .update(canonicalJson({
      createdAt, app: appMeta, accountId: account, schema: schemaMeta, files: fileManifest,
      excluded, runtimeExcludedFields, runtime: sanitizedRuntime, security: normalizedSecurity,
    }))
    .digest('hex')
    .slice(0, 20)}`;

  const payload = {
    format: ENCRYPTED_BACKUP_PAYLOAD_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    backupId: id,
    createdAt,
    app: appMeta,
    accountId: account,
    schema: schemaMeta,
    files: normalized.files.map((file) => ({
      path: file.path,
      size: file.size,
      sha256: file.sha256,
      mode: file.mode,
      mtimeMs: file.mtimeMs,
      base64: file.bytes.toString('base64'),
    })),
    excluded,
    runtimeExcludedFields,
    runtime: sanitizedRuntime,
    security: normalizedSecurity,
  };

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  if (Number.isFinite(maxBytes) && plaintext.length > maxBytes) {
    fail(E.TOO_LARGE, `encrypted backup payload exceeds the ${maxBytes} byte limit`);
  }
  // Safety net: the recovery key must never be inside what gets encrypted.
  const keyBytes = Buffer.from(passphrase, 'utf8');
  if (plaintext.includes(keyBytes)) {
    fail(E.KEY_LEAK, 'refusing to create an archive: the backup passphrase appears in the payload data; remove it first');
  }
  for (const file of normalized.files) {
    if (file.bytes.includes(keyBytes)) {
      fail(E.KEY_LEAK, 'refusing to create an archive: the backup passphrase appears in a backed-up file; remove it first', {
        path: file.path,
      });
    }
  }
  const archive = sealPayload(plaintext, passphrase, randomBytes);
  const manifest = buildManifest({
    backupId: id, createdAt, app: appMeta, accountId: account, schema: schemaMeta,
    files: normalized.files, excluded, runtimeExcludedFields,
    runtime: sanitizedRuntime, security: normalizedSecurity,
  });
  return {
    archive,
    id,
    createdAt,
    archiveSha256: sha256Hex(archive),
    bytes: archive.length,
    manifest,
  };
}

// ---------------------------------------------------------------------------
// Restore: preview → stage → commit
// ---------------------------------------------------------------------------

function normalizeSelection(selection, backupFiles) {
  if (selection === undefined || selection === null) {
    return { requested: null, selectedPaths: backupFiles.map((file) => file.path) };
  }
  let paths;
  if (Array.isArray(selection)) paths = selection;
  else if (isPlainObject(selection) && Array.isArray(selection.paths)) paths = selection.paths;
  else fail(E.INVALID_INPUT, 'selection must be an array of paths or { paths: [...] }');
  if (paths.length === 0) fail(E.INVALID_INPUT, 'selection must contain at least one path');
  const known = new Set(backupFiles.map((file) => file.path));
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== 'string') fail(E.INVALID_INPUT, 'selection paths must be strings');
    if (!known.has(path)) {
      fail(E.SELECTION_UNKNOWN, `selected path is not present in the backup: ${path}`, { path });
    }
    if (seen.has(path)) fail(E.INVALID_INPUT, `duplicate selection path: ${path}`, { path });
    seen.add(path);
  }
  return {
    requested: [...paths],
    selectedPaths: backupFiles.filter((file) => seen.has(file.path)).map((file) => file.path),
  };
}

function normalizeReplacePaths(replacePaths, selectedPaths) {
  if (replacePaths === undefined || replacePaths === null) return new Set();
  if (!Array.isArray(replacePaths)) fail(E.INVALID_INPUT, 'replacePaths must be an array of selected paths');
  const selected = new Set(selectedPaths);
  const out = new Set();
  for (const path of replacePaths) {
    if (typeof path !== 'string') fail(E.INVALID_INPUT, 'replacePaths entries must be strings');
    if (!selected.has(path)) {
      fail(E.INVALID_INPUT, `replacePaths entry is not part of the restore selection: ${path}`, { path });
    }
    if (out.has(path)) fail(E.INVALID_INPUT, `duplicate replacePaths entry: ${path}`, { path });
    out.add(path);
  }
  return out;
}

function checkSchemaCompatibility(backupSchema, currentSchema) {
  if (Array.isArray(currentSchema.supportedBackupVersions)) {
    return currentSchema.supportedBackupVersions.includes(backupSchema.version);
  }
  const min = currentSchema.minBackupVersion ?? 0;
  return backupSchema.version <= currentSchema.version && backupSchema.version >= min;
}

function buildRestorePlan(input) {
  if (!isPlainObject(input)) fail(E.INVALID_INPUT, 'restore input must be an object');
  const {
    archive, passphrase, current = [], selection, expectedAccountId, currentSchema,
    availableBytes, currentSecurity, replacePaths, overwriteExisting = false,
  } = input;
  if (typeof overwriteExisting !== 'boolean') fail(E.INVALID_INPUT, 'overwriteExisting must be a boolean');
  const decrypted = decryptEncryptedBackup(archive, passphrase);

  const { files: currentFiles } = normalizeFileEntries(current, { label: 'current', maxBytes: Infinity });
  const selectionInfo = normalizeSelection(selection, decrypted.files);
  const selectedSet = new Set(selectionInfo.selectedPaths);
  const replaceSet = normalizeReplacePaths(replacePaths, selectionInfo.selectedPaths);
  const currentMap = new Map(currentFiles.map((file) => [file.path, file]));

  const issues = [];
  const gate = evaluateRestoreSecurityGate({
    backupSecurity: decrypted.security, currentSecurity: currentSecurity ?? {},
  });
  issues.push(...gate.issues);

  // Account ownership.
  let accountCheck;
  if (decrypted.accountId === null) accountCheck = 'not-required';
  else if (expectedAccountId === undefined || expectedAccountId === null || expectedAccountId === '') {
    accountCheck = 'unverified';
    issues.push({
      code: E.ACCOUNT_UNVERIFIED,
      message: 'the backup declares an accountId but restore did not assert expectedAccountId; refusing unverified ownership',
      details: { accountId: decrypted.accountId },
    });
  } else if (expectedAccountId !== decrypted.accountId) {
    accountCheck = 'mismatch';
    issues.push({
      code: E.ACCOUNT_MISMATCH,
      message: 'backup accountId does not match the expected account; refusing to restore another account\'s data',
      details: { expectedAccountId, backupAccountId: decrypted.accountId },
    });
  } else accountCheck = 'ok';

  // Schema compatibility.
  let schemaCheck;
  if (decrypted.schema === null) schemaCheck = 'not-applicable';
  else if (currentSchema === undefined || currentSchema === null || !isPlainObject(currentSchema)
    || !Number.isSafeInteger(currentSchema.version)) {
    schemaCheck = 'unverified';
    issues.push({
      code: E.SCHEMA_UNVERIFIED,
      message: 'the backup carries schema metadata but currentSchema { version } was not supplied; refusing unverified compatibility',
      details: { backupSchemaVersion: decrypted.schema.version },
    });
  } else {
    const compatible = checkSchemaCompatibility(decrypted.schema, currentSchema);
    schemaCheck = compatible ? 'ok' : 'incompatible';
    if (!compatible) {
      issues.push({
        code: E.SCHEMA_INCOMPATIBLE,
        message: `backup schema version ${decrypted.schema.version} is not compatible with current schema version ${currentSchema.version}`,
        details: { backupSchemaVersion: decrypted.schema.version, currentSchemaVersion: currentSchema.version },
      });
    }
  }

  // Action plan.
  const actions = [];
  const notSelected = [];
  for (const backupFile of decrypted.files) {
    if (!selectedSet.has(backupFile.path)) { notSelected.push(backupFile.path); continue; }
    const currentFile = currentMap.get(backupFile.path);
    if (!currentFile) {
      actions.push({
        path: backupFile.path, action: 'add', size: backupFile.size, mode: backupFile.mode,
        sha256: backupFile.sha256, mtimeMs: backupFile.mtimeMs,
      });
      continue;
    }
    if (currentFile.sha256 === backupFile.sha256) {
      actions.push({
        path: backupFile.path, action: 'unchanged', size: backupFile.size, mode: backupFile.mode,
        sha256: backupFile.sha256, mtimeMs: backupFile.mtimeMs,
      });
      continue;
    }
    const currentIsNewer = currentFile.mtimeMs > backupFile.mtimeMs;
    if (overwriteExisting || replaceSet.has(backupFile.path)) {
      actions.push({
        path: backupFile.path, action: 'replace',
        reason: currentIsNewer ? 'current-newer-explicitly-overwritten' : 'current-differs-explicitly-overwritten',
        size: backupFile.size, mode: backupFile.mode, sha256: backupFile.sha256, mtimeMs: backupFile.mtimeMs,
        previousSize: currentFile.size, previousSha256: currentFile.sha256,
        previousMode: currentFile.mode, previousMtimeMs: currentFile.mtimeMs,
      });
    } else {
      actions.push({
        path: backupFile.path, action: 'keep-current',
        reason: currentIsNewer ? 'current-newer' : 'current-differs',
        size: backupFile.size, mode: backupFile.mode, sha256: backupFile.sha256, mtimeMs: backupFile.mtimeMs,
        currentSize: currentFile.size, currentSha256: currentFile.sha256,
        currentMode: currentFile.mode, currentMtimeMs: currentFile.mtimeMs,
        requiresConfirmation: true,
      });
    }
  }
  const summary = {
    add: actions.filter((a) => a.action === 'add').length,
    replace: actions.filter((a) => a.action === 'replace').length,
    unchanged: actions.filter((a) => a.action === 'unchanged').length,
    keepCurrent: actions.filter((a) => a.action === 'keep-current').length,
    notSelected: notSelected.length,
    bytesToWrite: actions.filter((a) => a.action === 'add' || a.action === 'replace')
      .reduce((sum, a) => sum + a.size, 0),
  };

  // Available space for the new/changed bytes.
  let spaceCheck;
  if (availableBytes === undefined || availableBytes === null) spaceCheck = 'skipped';
  else {
    if (typeof availableBytes !== 'number' || !Number.isFinite(availableBytes) || availableBytes < 0) {
      fail(E.INVALID_INPUT, 'availableBytes must be a finite non-negative number');
    }
    if (availableBytes < summary.bytesToWrite) {
      spaceCheck = 'insufficient';
      issues.push({
        code: E.INSUFFICIENT_SPACE,
        message: `not enough free space to stage the restore: need ${summary.bytesToWrite} bytes, have ${availableBytes}`,
        details: { requiredBytes: summary.bytesToWrite, availableBytes },
      });
    } else spaceCheck = 'ok';
  }

  const runtimePlan = planRuntimeRestore(decrypted.runtime, {
    backupSecurity: decrypted.security, currentSecurity: currentSecurity ?? {},
  });

  const checks = {
    integrity: 'verified',
    account: accountCheck,
    schema: schemaCheck,
    space: spaceCheck,
    security: gate.ok ? 'ok' : 'blocked',
  };

  const preview = {
    ok: issues.length === 0,
    issues,
    checks,
    backup: {
      id: decrypted.backupId,
      createdAt: decrypted.createdAt,
      files: decrypted.files.length,
      bytes: decrypted.manifest.counts.bytes,
      excludedFiles: decrypted.excluded.length,
      excludedRuntimeFields: decrypted.runtimeExcludedFields.length,
      accountId: decrypted.accountId,
      schema: decrypted.schema,
      app: decrypted.app,
      runtimeCounts: decrypted.manifest.runtimeCounts,
    },
    selection: {
      requested: selectionInfo.requested,
      selected: selectionInfo.selectedPaths,
      notSelected,
    },
    actions,
    summary,
    runtime: {
      counts: runtimePlan.counts,
      suppressed: runtimePlan.suppressed,
      allInactive: true,
      requiresReconciliation: true,
    },
    security: {
      ok: gate.ok,
      revokedSubjects: gate.revokedSubjects,
      publishedKeyCount: gate.publishedKeys.length,
      backupEpochs: gate.backupEpochs,
      currentEpochs: gate.currentEpochs,
    },
  };

  return { decrypted, currentFiles, selectionInfo, selectedSet, actions, summary, issues, checks, gate, runtimePlan, preview };
}

/**
 * Preview a restore into a staging area without changing anything.
 * Integrity failures throw; ownership/schema/space/security problems are
 * returned as `issues` with `ok: false` and `checks` detail.
 */
export function previewRestore(input) {
  return buildRestorePlan(input).preview;
}

function throwFirstIssue(issues) {
  const issue = issues[0];
  if (!issue) return;
  throw new EncryptedBackupError(issue.code, issue.message, issue.details ?? {});
}

/**
 * Build a staging object (pure; current state is untouched). Any blocking
 * preview issue throws its typed error. Commit later with commitRestore.
 */
export function stageRestore(input) {
  const prep = buildRestorePlan(input);
  throwFirstIssue(prep.issues);

  const { decrypted, currentFiles, actions, preview, runtimePlan } = prep;
  const currentMap = new Map(currentFiles.map((file) => [file.path, file]));
  const backupMap = new Map(decrypted.files.map((file) => [file.path, file]));
  const target = new Map(currentFiles.map((file) => [file.path, cloneFileRecord(file)]));
  const stagedFiles = [];
  const preservedFiles = [];

  for (const action of actions) {
    if (action.action !== 'add' && action.action !== 'replace') continue;
    const backupFile = backupMap.get(action.path);
    const copied = cloneFileRecord(backupFile);
    if (action.action === 'replace') preservedFiles.push(cloneFileRecord(currentMap.get(action.path)));
    target.set(action.path, copied);
    stagedFiles.push(cloneFileRecord(backupFile));
  }
  const targetFiles = [...target.values()].sort((a, b) => comparePath(a.path, b.path));
  const baseFingerprint = fingerprintFileState(currentFiles);
  const stagingId = `stg_${createHash('sha256').update(canonicalJson({
    archiveId: decrypted.backupId,
    baseFingerprint,
    stagedFiles: stagedFiles.map((file) => fileManifestEntry(file)),
    runtime: runtimePlan.runtime,
  })).digest('hex').slice(0, 20)}`;

  return {
    stagingId,
    archiveId: decrypted.backupId,
    archiveCreatedAt: decrypted.createdAt,
    baseFingerprint,
    stagedFiles,
    targetFiles,
    preservedFiles,
    runtime: runtimePlan.runtime,
    preview,
    runtimeInactive: true,
    requiresReconciliation: true,
  };
}

function isStagingShape(value) {
  return isPlainObject(value)
    && typeof value.stagingId === 'string'
    && typeof value.baseFingerprint === 'string'
    && typeof value.archiveId === 'string'
    && Array.isArray(value.targetFiles)
    && Array.isArray(value.stagedFiles)
    && Array.isArray(value.preservedFiles)
    && isPlainObject(value.runtime)
    && isPlainObject(value.preview);
}

/**
 * Commit a staged restore to an in-memory next state. Never mutates `staging`
 * or `current`. Fails if the current state changed since staging.
 */
export function commitRestore(staging, current = []) {
  if (!isStagingShape(staging)) fail(E.STAGING_INVALID, 'commitRestore requires a staging object produced by stageRestore');
  const fingerprint = fingerprintFileState(current);
  if (fingerprint !== staging.baseFingerprint) {
    fail(E.STAGING_STALE, 'current state changed after staging; re-run previewRestore and stageRestore before committing');
  }
  const files = staging.targetFiles.map((file) => {
    const normalized = normalizeFileEntries([file], { label: 'staging target', maxBytes: Infinity }).files[0];
    return cloneFileRecord(normalized);
  }).sort((a, b) => comparePath(a.path, b.path));
  const preservedFiles = staging.preservedFiles.map((file) => cloneFileRecord(
    normalizeFileEntries([file], { label: 'staging preserved', maxBytes: Infinity }).files[0],
  ));
  const actions = Array.isArray(staging.preview.actions) ? staging.preview.actions : [];
  return {
    ok: true,
    stagingId: staging.stagingId,
    archiveId: staging.archiveId,
    files,
    preservedFiles,
    restoredPaths: staging.stagedFiles.map((file) => file.path),
    unchangedPaths: actions.filter((a) => a.action === 'unchanged').map((a) => a.path),
    keptCurrentPaths: actions.filter((a) => a.action === 'keep-current').map((a) => a.path),
    runtime: jsonClone(staging.runtime),
    runtimeInactive: true,
    requiresReconciliation: true,
    preview: jsonClone(staging.preview),
  };
}

// ---------------------------------------------------------------------------
// Retention (pure planning; the caller performs the actual archive deletion)
// ---------------------------------------------------------------------------

/**
 * Plan which backup archive records to keep. Pure: returns kept/removed
 * records for the caller to delete. Keep policy = newest `keepLast` archives
 * ∪ archives no older than `keepDays` (when supplied). `now` is required when
 * `keepDays` is used. Inputs are never mutated.
 */
export function planRetention(entries, policy = {}) {
  if (!Array.isArray(entries)) fail(E.INVALID_INPUT, 'retention entries must be an array');
  if (!isPlainObject(policy)) fail(E.INVALID_INPUT, 'retention policy must be an object');
  const { keepLast, keepDays, now } = policy;
  const unknown = Object.keys(policy).filter((key) => !['keepLast', 'keepDays', 'now'].includes(key));
  if (unknown.length) fail(E.INVALID_INPUT, `unknown retention policy field: ${unknown[0]}`);
  if (keepLast === undefined && keepDays === undefined) {
    fail(E.INVALID_INPUT, 'retention policy requires keepLast and/or keepDays');
  }
  if (keepLast !== undefined && (!Number.isSafeInteger(keepLast) || keepLast < 1)) {
    fail(E.INVALID_INPUT, 'keepLast must be a positive integer');
  }
  if (keepDays !== undefined && (typeof keepDays !== 'number' || !Number.isFinite(keepDays) || keepDays < 0)) {
    fail(E.INVALID_INPUT, 'keepDays must be a finite non-negative number');
  }
  let nowMs;
  if (keepDays !== undefined) nowMs = toEpochMs(now, 'now', {});
  else if (now !== undefined) nowMs = toEpochMs(now, 'now', {});

  const seen = new Set();
  const normalized = entries.map((entry, index) => {
    if (!isPlainObject(entry)) fail(E.INVALID_INPUT, `retention entry ${index} must be an object`);
    if (typeof entry.id !== 'string' || entry.id.length === 0) fail(E.INVALID_INPUT, `retention entry ${index} needs a string id`);
    if (seen.has(entry.id)) fail(E.INVALID_INPUT, `duplicate retention entry id: ${entry.id}`);
    seen.add(entry.id);
    const createdMs = new Date(entry.createdAt).getTime();
    if (!Number.isFinite(createdMs)) fail(E.INVALID_INPUT, `retention entry ${entry.id} has an invalid createdAt`);
    if (entry.bytes !== undefined && (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0)) {
      fail(E.INVALID_INPUT, `retention entry ${entry.id} has an invalid bytes value`);
    }
    return { entry, id: entry.id, createdMs };
  });
  normalized.sort((a, b) => (b.createdMs - a.createdMs) || comparePath(a.id, b.id));

  const kept = [];
  const removed = [];
  normalized.forEach((item, index) => {
    const withinLast = keepLast !== undefined && index < keepLast;
    const withinDays = keepDays !== undefined && (nowMs - item.createdMs) <= keepDays * DAY_MS;
    if (withinLast || withinDays) kept.push(item.entry);
    else {
      removed.push({
        ...item.entry,
        reason: withinLast ? 'beyond-keep-last' : (keepDays !== undefined && nowMs - item.createdMs > keepDays * DAY_MS
          ? 'older-than-keep-days'
          : 'beyond-keep-last'),
      });
    }
  });
  return {
    kept,
    removed,
    keptIds: kept.map((entry) => entry.id),
    removedIds: removed.map((entry) => entry.id),
    nowMs: nowMs ?? null,
  };
}

/** Convenience wrapper: builds a retention index entry from createEncryptedBackup() output. */
export function retentionEntryFromBackup(result) {
  if (!isPlainObject(result) || typeof result.id !== 'string' || typeof result.createdAt !== 'string'
    || !Number.isSafeInteger(result.bytes)) {
    fail(E.INVALID_INPUT, 'retentionEntryFromBackup expects a createEncryptedBackup result');
  }
  return { id: result.id, createdAt: result.createdAt, bytes: result.bytes };
}

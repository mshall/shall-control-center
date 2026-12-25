// VANTHOR-DATA-COMPAT — additive, local-only compatibility helpers for the
// Vanthor identity transition (workstream: VANTHOR-DATA-COMPAT).
//
// This module is a wiring-ready library, not wired into app.js/server.js by
// this workstream. It owns four narrow concerns:
//
//   1. Path/identity resolution
//        canonical app dir `vanthor` + `data/` with discovery of the real
//        legacy profile dirs (`shall-control-center`, `-dev`, `-beta` and the
//        Windows `ShallControlCenter\<profile>` vendor dir) and canonical
//        `VANTHOR_*` env precedence with a legacy `SHALL_*` fallback.
//   2. Env aliases
//        `VANTHOR_<SUFFIX>` wins whenever the own property is present (even
//        an empty string — same contract as w704 vanthorIdentity.resolveEnv),
//        else `SHALL_<SUFFIX>`, else the caller's fallback. Stable-identity
//        and secret-like suffixes are legacy-only: they are NEVER aliased and
//        reports carry no values.
//   3. Config namespace
//        client preference/config keys are canonicalised to `vanthor.<stem>`
//        (was `shall.<stem>`) with read-only legacy fallback. Reads never
//        write or copy legacy values into the canonical key; writes only go
//        to the canonical key. No value is ever logged or included in a
//        descriptor.
//   4. Data-dir migration (plan -> verified staging copy -> atomic rename)
//        The legacy directory is never modified or deleted; it is preserved
//        as the source/backup. Exclusion is by relative PATH NAME only: an
//        entry matching the existing shall-backup secret-path denylist is
//        skipped before any read. This is NOT content scanning. Every other
//        regular file (including one under an ordinary name that contains
//        secret material) is read, hashed and copied byte-for-byte into the
//        local target by design. Symlinks, special files and unsafe paths
//        block the plan. The copy is hash/size/mode verified in staging, the
//        source is re-verified, and only then is the staging dir renamed onto
//        the canonical target (absent or empty). A foreign/non-empty target
//        is refused. A journal + staging dir make an interrupted run
//        resumable. Nothing is ever overwritten outside our own
//        staging/journal.
//
// Hard boundaries (see docs/implementation/workstreams/vanthor-data-compat.md):
//   - pure Node built-ins, the shared vanthorIdentity env-suffix classifier
//     and the read-only shall-backup secret-path denylist;
//   - no network, no credentials, no Keychain access, no shell, no signing,
//     no OAuth, no DB access, no app wiring, no process/env mutation;
//   - the path-name denylist is the ONLY secret exclusion: content is never
//     scanned and no claim is made about secret material under an ordinary
//     file name. Non-denylisted bytes are copied byte-for-byte to the local
//     target; operators should review and back up before migrating. Plan,
//     result and journal carry metadata only (relative paths, counts, hashes,
//     codes) and never file contents or env values;
//   - stable identifiers stay unchanged and are listed in
//     STABLE_IDENTITY_EXCEPTIONS below.
//
// Compatibility contract: every result is JSON-serialisable, contains only
// metadata (relative paths, counts, hashes, codes) and has a
// `schema`/`version` pair. Behaviour is deterministic for the same inputs
// except for injected clock timestamps and filesystem state.

import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, readSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { isDefaultSecretPath } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  STABLE_IDENTITY_ENV_SUFFIXES,
  classifyEnvSuffix as classifyIdentityEnvSuffix,
  isSecretEnvSuffix as isSecretEnvSuffixName,
} from './vanthorIdentity.js';

// ---------------------------------------------------------------------------
// Version / schema constants
// ---------------------------------------------------------------------------

export const VANTHOR_DATA_COMPAT_VERSION = 1;
export const VANTHOR_DATA_COMPAT_SCHEMA = 'vanthor.data-compat.v1';
export const MIGRATION_PLAN_SCHEMA = 'vanthor.data-compat.migrationPlan.v1';
export const MIGRATION_JOURNAL_SCHEMA = 'vanthor.data-compat.journal.v1';
export const MIGRATION_EXECUTION_SCHEMA = 'vanthor.data-compat.execution.v1';

/** Canonical app directory name and data subdirectory. */
export const VANTHOR_APP_DIR = 'vanthor';
export const VANTHOR_DATA_SUBDIR = 'data';

/** Canonical/legacy client config namespaces (localStorage prefix). */
export const VANTHOR_CONFIG_NAMESPACE = 'vanthor';
export const LEGACY_CONFIG_NAMESPACE = 'shall';

/** Real legacy profile directory names found in the repository. */
export const LEGACY_PROFILES = Object.freeze([
  Object.freeze({ id: 'stable', name: 'shall-control-center' }),
  Object.freeze({ id: 'development', name: 'shall-control-center-dev' }),
  Object.freeze({ id: 'beta', name: 'shall-control-center-beta' }),
]);

/** Windows packaging placed profiles under %LOCALAPPDATA%\ShallControlCenter\<profile>. */
export const LEGACY_WINDOWS_VENDOR_DIR = 'ShallControlCenter';

/** The database filename is a stable identifier and is intentionally NOT renamed. */
export const STABLE_DB_BASENAME = 'shall-control-center.db';

/** Environment namespace prefixes. */
export const ENV_NAMESPACE_CANONICAL = 'VANTHOR_';
export const ENV_NAMESPACE_LEGACY = 'SHALL_';

/** Structured, non-secret error codes used by plan/execution results. */
export const VANTHOR_COMPAT_CODES = Object.freeze({
  SYMLINK_REFUSED: 'ERR_SYMLINK_REFUSED',
  SPECIAL_FILE_REFUSED: 'ERR_SPECIAL_FILE_REFUSED',
  TRAVERSAL_REFUSED: 'ERR_TRAVERSAL_REFUSED',
  TARGET_NOT_EMPTY: 'ERR_TARGET_NOT_EMPTY',
  TARGET_UNSAFE: 'ERR_TARGET_UNSAFE',
  SOURCE_MISSING: 'ERR_SOURCE_MISSING',
  SOURCE_UNSAFE: 'ERR_SOURCE_UNSAFE',
  SOURCE_CHANGED: 'ERR_SOURCE_CHANGED',
  PATH_OVERLAP: 'ERR_PATH_OVERLAP',
  SOURCE_EQUALS_TARGET: 'ERR_SOURCE_EQUALS_TARGET',
  ROOT_PATH_REFUSED: 'ERR_ROOT_PATH_REFUSED',
  PLAN_LIMIT_EXCEEDED: 'ERR_PLAN_LIMIT_EXCEEDED',
  SOURCE_UNREADABLE: 'ERR_SOURCE_UNREADABLE',
  PLAN_INTEGRITY: 'ERR_PLAN_INTEGRITY',
  INVALID_PLAN: 'ERR_INVALID_PLAN',
  JOURNAL_CORRUPT: 'ERR_JOURNAL_CORRUPT',
  JOURNAL_MISMATCH: 'ERR_JOURNAL_MISMATCH',
  STAGING_UNSAFE: 'ERR_STAGING_UNSAFE',
  STAGING_CONFLICT: 'ERR_STAGING_CONFLICT',
  LOCKED: 'ERR_MIGRATION_LOCKED',
  PREFLIGHT_FAILED: 'ERR_PREFLIGHT_FAILED',
  COPY_FAILED: 'ERR_COPY_FAILED',
  COPY_VERIFY_FAILED: 'ERR_COPY_VERIFY_FAILED',
  COMMIT_FAILED: 'ERR_COMMIT_FAILED',
  TARGET_VERIFY_FAILED: 'ERR_TARGET_VERIFY_FAILED',
});

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function timestamp(clock) {
  let value;
  try { value = typeof clock === 'function' ? clock() : new Date(); } catch { value = new Date(); }
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  return new Date().toISOString();
}

function lstatOrNull(path) {
  try { return lstatSync(path); } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// 1. Platform paths, data-dir resolution and legacy discovery
// ---------------------------------------------------------------------------

function normalisePlatform(platform) {
  return platform === 'darwin' || platform === 'win32' ? platform : 'linux';
}

/**
 * Pure path model for the canonical Vanthor app/data dirs and every known
 * legacy profile data dir on the given platform. Performs no filesystem I/O.
 *
 *   darwin : ~/Library/Application Support/vanthor/data
 *   win32  : %LOCALAPPDATA%/vanthor/data
 *   linux  : $XDG_DATA_HOME|~/.local/share/vanthor/data
 *
 * Legacy stable/development/beta profile dirs keep their own names; they are
 * reported, never silently merged into the stable canonical dir.
 */
export function platformCompatPaths({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (typeof home !== 'string' || home.length === 0) throw new TypeError('home must be a non-empty string');
  const os = normalisePlatform(platform);
  let base;
  if (os === 'darwin') base = join(home, 'Library', 'Application Support');
  else if (os === 'win32') base = typeof env?.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== '' ? resolve(env.LOCALAPPDATA) : join(home, 'AppData', 'Local');
  else base = typeof env?.XDG_DATA_HOME === 'string' && env.XDG_DATA_HOME.trim() !== '' ? resolve(env.XDG_DATA_HOME) : join(home, '.local', 'share');

  const canonicalAppRoot = join(base, VANTHOR_APP_DIR);
  const canonicalDataDir = join(canonicalAppRoot, VANTHOR_DATA_SUBDIR);
  const legacy = LEGACY_PROFILES.map((profile) => {
    const appRoot = os === 'win32'
      ? join(base, LEGACY_WINDOWS_VENDOR_DIR, profile.name)
      : join(base, profile.name);
    return Object.freeze({ id: profile.id, name: profile.name, appRoot, dataDir: join(appRoot, VANTHOR_DATA_SUBDIR) });
  });
  return Object.freeze({ platform: os, base, canonicalAppRoot, canonicalDataDir, legacy: Object.freeze(legacy) });
}

/**
 * Resolve the effective data dir without touching the filesystem.
 *
 * Precedence:
 *   1. VANTHOR_DATA_DIR (own property present and non-empty) — canonical override
 *   2. VANTHOR_DATA_DIR present but empty — explicit empty override: canonical
 *      platform default, NEVER the legacy SHALL_DATA_DIR fallback
 *   3. SHALL_DATA_DIR (legacy fallback, still honoured read-only)
 *   4. canonical platform default (.../vanthor/data)
 *
 * Returns metadata (source, legacy flag) plus the resolved path so callers
 * never have to guess where the path came from. A legacy fallback means the
 * existing data location keeps working until the owner runs the migration.
 */
export function resolveDataDirCompat({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const paths = platformCompatPaths({ platform, env, home });
  const result = (dataDir, source, legacy) => Object.freeze({
    dataDir, appRoot: dirname(dataDir), source, legacy,
    canonicalDefault: paths.canonicalDataDir,
    explicitOverride: source === 'VANTHOR_DATA_DIR' || source === 'SHALL_DATA_DIR',
  });

  if (hasOwn(env, 'VANTHOR_DATA_DIR')) {
    const raw = env.VANTHOR_DATA_DIR;
    if (typeof raw === 'string' && raw.trim() !== '') return result(resolve(raw), 'VANTHOR_DATA_DIR', false);
    return result(paths.canonicalDataDir, 'platform-default', false);
  }
  if (hasOwn(env, 'SHALL_DATA_DIR')) {
    const raw = env.SHALL_DATA_DIR;
    if (typeof raw === 'string' && raw.trim() !== '') return result(resolve(raw), 'SHALL_DATA_DIR', true);
  }
  return result(paths.canonicalDataDir, 'platform-default', false);
}

/** String convenience wrapper for brand.js-style callers. */
export function resolveVanthorDataDir(options = {}) {
  return resolveDataDirCompat(options).dataDir;
}

/**
 * Read-only discovery of legacy data dirs. Returns every candidate (existing
 * or not) with its filesystem state; nothing is created or modified.
 * A symlink candidate is reported as `state:'symlink'` and is never eligible.
 */
export function discoverLegacyDataSources({ platform = process.platform, env = process.env, home = homedir(), lstat = lstatSync } = {}) {
  if (typeof lstat !== 'function') throw new TypeError('lstat must be a function');
  const paths = platformCompatPaths({ platform, env, home });
  const resolved = resolveDataDirCompat({ platform, env, home });
  const describe = (id, name, dataDir, explicitEnv) => {
    let state = 'missing';
    try {
      const appRootStat = lstat(dirname(dataDir));
      if (appRootStat.isSymbolicLink()) {
        state = 'symlink'; // profile dir itself is a symlink: never auto-plan through it
      } else {
        const stat = lstat(dataDir);
        if (stat.isSymbolicLink()) state = 'symlink';
        else if (stat.isDirectory()) state = 'directory';
        else state = 'not-directory';
      }
    } catch { state = 'missing'; }
    return Object.freeze({
      id, name, dataDir, appRoot: dirname(dataDir), state, exists: state !== 'missing', explicitEnv,
      eligibleForAutoPlan: state === 'directory' && id === 'stable' && explicitEnv === null && !resolved.explicitOverride,
    });
  };

  const out = [];
  if (hasOwn(env, 'SHALL_DATA_DIR') && typeof env.SHALL_DATA_DIR === 'string' && env.SHALL_DATA_DIR.trim() !== '') {
    out.push(describe('legacy-env-override', 'SHALL_DATA_DIR', resolve(env.SHALL_DATA_DIR), 'SHALL_DATA_DIR'));
  }
  for (const profile of paths.legacy) out.push(describe(profile.id, profile.name, profile.dataDir, null));
  return out;
}

// ---------------------------------------------------------------------------
// 2. Environment aliases (values never appear in descriptors)
// ---------------------------------------------------------------------------

// The stable-identity list and the secret-suffix classification are shared
// with vanthorIdentity (single definition; both helpers stay consistent).
// These suffixes are NEVER aliased to VANTHOR_*: a new brand name must not be
// able to re-point them at another identity.
export { STABLE_IDENTITY_ENV_SUFFIXES };

const ENV_SUFFIX_RE = /^[A-Z][A-Z0-9_]*$/;

function assertEnvSuffix(suffix) {
  if (typeof suffix !== 'string' || suffix.length === 0 || suffix.length > 120 || !ENV_SUFFIX_RE.test(suffix)
      || suffix.startsWith(ENV_NAMESPACE_CANONICAL) || suffix.startsWith(ENV_NAMESPACE_LEGACY)) {
    throw new TypeError('env suffix must be an uppercase identifier such as DATA_DIR or PORT (without a VANTHOR_/SHALL_ prefix)');
  }
  return suffix;
}

/** True when the suffix name looks like secret-bearing material (shared classifier; never printed). */
export function isSecretEnvSuffix(suffix) {
  assertEnvSuffix(suffix);
  return isSecretEnvSuffixName(suffix);
}

/**
 * How a suffix may be aliased:
 *   'stable-identity' — legacy SHALL_* only (Keychain channel/profile, OAuth)
 *   'secret'          — legacy SHALL_* only (no secret value is aliased/copied)
 *   'aliasable'       — VANTHOR_<suffix> preferred, SHALL_<suffix> fallback
 */
export function classifyEnvSuffix(suffix) {
  assertEnvSuffix(suffix);
  return classifyIdentityEnvSuffix(suffix);
}

/** Names for a suffix. `canonical` is only consulted for aliasable suffixes. */
export function envAliasNames(suffix) {
  assertEnvSuffix(suffix);
  return Object.freeze({ canonical: `${ENV_NAMESPACE_CANONICAL}${suffix}`, legacy: `${ENV_NAMESPACE_LEGACY}${suffix}` });
}

/**
 * Resolve one env value with Vanthor precedence.
 * VANTHOR_<suffix> wins whenever the own property is present — even when the
 * value is the empty string — else SHALL_<suffix>, else `fallback`.
 * Stable-identity and secret-like suffixes may only be read from SHALL_*;
 * a VANTHOR_* name for them is ignored by construction.
 */
export function resolveEnvCompat(env, suffix, fallback = undefined) {
  if (env === null || typeof env !== 'object') throw new TypeError('env must be an object');
  assertEnvSuffix(suffix);
  const names = envAliasNames(suffix);
  const classification = classifyEnvSuffix(suffix);
  const aliasMode = classification === 'aliasable' ? 'aliased' : 'legacy-only';

  if (classification === 'aliasable' && hasOwn(env, names.canonical)) {
    return { suffix, ...names, value: env[names.canonical], source: 'canonical', present: true, aliasMode, classification };
  }
  if (hasOwn(env, names.legacy)) {
    return { suffix, ...names, value: env[names.legacy], source: 'legacy', present: true, aliasMode, classification };
  }
  return { suffix, ...names, value: fallback, source: 'fallback', present: false, aliasMode, classification };
}

/**
 * Value-free descriptor of an env resolution for plans, logs and diagnostics.
 * It NEVER contains the value: for non-secret suffixes only presence/length
 * metadata is included; secret-like suffixes only get `secret:true`.
 */
export function describeEnvCompat(env, suffix) {
  const resolved = resolveEnvCompat(env, suffix, undefined);
  const secret = resolved.classification === 'secret' || isSecretEnvSuffix(suffix);
  const descriptor = {
    suffix: resolved.suffix,
    canonicalName: resolved.canonical,
    legacyName: resolved.legacy,
    aliasMode: resolved.aliasMode,
    classification: resolved.classification,
    source: resolved.source,
    present: resolved.present,
    secret,
  };
  if (!secret) {
    const value = resolved.present ? resolved.value : undefined;
    descriptor.hasValue = typeof value === 'string' && value.length > 0;
    descriptor.valueLength = typeof value === 'string' ? value.length : 0;
  }
  return descriptor;
}

// ---------------------------------------------------------------------------
// 3. Config namespace (`vanthor.*` canonical, read-only `shall.*` fallback)
// ---------------------------------------------------------------------------

const SECRET_CONFIG_KEY_RE = /(token|secret|password|passwd|credential|cookie|auth|scope|hint|nonce|verifier|private.?key)/i;
const CONFIG_KEY_MAX_LENGTH = 240;

function normaliseConfigStem(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > CONFIG_KEY_MAX_LENGTH) {
    throw new TypeError('config key must be a non-empty string of at most 240 characters');
  }
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new TypeError('config key must not contain control characters');
  let stem = key;
  if (stem.startsWith(`${VANTHOR_CONFIG_NAMESPACE}.`)) stem = stem.slice(VANTHOR_CONFIG_NAMESPACE.length + 1);
  else if (stem.startsWith(`${LEGACY_CONFIG_NAMESPACE}.`)) stem = stem.slice(LEGACY_CONFIG_NAMESPACE.length + 1);
  if (stem.length === 0) throw new TypeError('config key must have a non-empty stem');
  return stem;
}

/** Canonical client config key: `v3.theme` / `shall.v3.theme` -> `vanthor.v3.theme`. */
export function canonicalConfigKey(key) {
  return `${VANTHOR_CONFIG_NAMESPACE}.${normaliseConfigStem(key)}`;
}

/** Legacy client config key: `v3.theme` / `vanthor.v3.theme` -> `shall.v3.theme`. */
export function legacyConfigKey(key) {
  return `${LEGACY_CONFIG_NAMESPACE}.${normaliseConfigStem(key)}`;
}

/** True for keys whose values must never be included in descriptors/reports. */
export function isSecretConfigKey(key) {
  return SECRET_CONFIG_KEY_RE.test(normaliseConfigStem(key));
}

function normaliseLegacyAliases(legacyAliases) {
  if (legacyAliases === undefined || legacyAliases === null) return [];
  if (!Array.isArray(legacyAliases)) throw new TypeError('legacyAliases must be an array of strings');
  return legacyAliases.filter((alias) => {
    if (typeof alias !== 'string' || alias.length === 0 || alias.length > CONFIG_KEY_MAX_LENGTH) throw new TypeError('legacy alias must be a non-empty string');
    if (/[\u0000-\u001f\u007f]/.test(alias)) throw new TypeError('legacy alias must not contain control characters');
    return true;
  });
}

function configCandidates(key, legacyAliases) {
  const canonicalKey = canonicalConfigKey(key);
  const legacy = legacyConfigKey(key);
  const aliases = normaliseLegacyAliases(legacyAliases);
  const legacyKeys = [legacy];
  for (const alias of aliases) if (alias !== canonicalKey && !legacyKeys.includes(alias)) legacyKeys.push(alias);
  return { canonicalKey, legacyKeys };
}

/**
 * Read a client config value: canonical `vanthor.*` first, then the legacy
 * `shall.*` key, then any explicit legacy aliases (e.g. `shall-theme` for the
 * classic theme store). Read-only: accepts only `getItem`; it never calls
 * `setItem`/`removeItem`, so a legacy value is never copied to the new key.
 * Missing is signalled by `null`/`undefined` from `getItem` (an empty string
 * is a real stored value).
 */
export function readConfigCompat(storage, key, { legacyAliases = [] } = {}) {
  if (!storage || typeof storage.getItem !== 'function') throw new TypeError('storage must expose getItem(key)');
  const { canonicalKey, legacyKeys } = configCandidates(key, legacyAliases);
  const canonicalValue = storage.getItem(canonicalKey);
  if (canonicalValue !== null && canonicalValue !== undefined) {
    return { found: true, value: canonicalValue, source: 'canonical', keyUsed: canonicalKey, canonicalKey, legacyKeys };
  }
  for (const legacyKey of legacyKeys) {
    const legacyValue = storage.getItem(legacyKey);
    if (legacyValue !== null && legacyValue !== undefined) {
      return { found: true, value: legacyValue, source: 'legacy', keyUsed: legacyKey, canonicalKey, legacyKeys };
    }
  }
  return { found: false, value: undefined, source: 'none', keyUsed: null, canonicalKey, legacyKeys };
}

/**
 * Value-free description of a config read (safe for diagnostics): key names,
 * origin and secret-like classification only. Never contains the value.
 */
export function describeConfigCompat(storage, key, { legacyAliases = [] } = {}) {
  const read = readConfigCompat(storage, key, { legacyAliases });
  return {
    canonicalKey: read.canonicalKey,
    legacyKeys: read.legacyKeys,
    found: read.found,
    source: read.source,
    keyUsed: read.keyUsed,
    secretLike: isSecretConfigKey(key),
  };
}

/**
 * Write ONLY the canonical `vanthor.*` key. Legacy keys are left exactly as
 * they were (no copy, no delete): readers keep falling back to them, and a
 * rollback to the legacy build still sees its own value.
 */
export function writeConfigCompat(storage, key, value, { legacyAliases = [] } = {}) {
  if (!storage || typeof storage.setItem !== 'function') throw new TypeError('storage must expose setItem(key, value)');
  const { canonicalKey } = configCandidates(key, legacyAliases);
  storage.setItem(canonicalKey, value);
  return { wrote: true, key: canonicalKey, legacyWritten: false, legacyRemoved: false };
}

// ---------------------------------------------------------------------------
// 4. Safe path classification + migration planning
// ---------------------------------------------------------------------------

/**
 * Validate a POSIX-style relative path from a data dir. Rejects absolute
 * paths, drive prefixes, backslashes, NULs, empty/dot/dot-dot segments and
 * colon segments (Windows alternate data streams) so a manifest can never
 * escape its root on this or another platform.
 */
export function normaliseCompatRelativePath(input) {
  if (typeof input !== 'string') return { ok: false, reason: 'not-string' };
  if (input.length === 0) return { ok: false, reason: 'empty' };
  if (input.length > 4096) return { ok: false, reason: 'too-long' };
  if (input.includes('\u0000')) return { ok: false, reason: 'nul-byte' };
  if (input.includes('\\')) return { ok: false, reason: 'backslash' };
  if (input.startsWith('/')) return { ok: false, reason: 'absolute' };
  if (/^[A-Za-z]:/.test(input)) return { ok: false, reason: 'drive-prefix' };
  const segments = input.split('/');
  for (const segment of segments) {
    if (segment === '') return { ok: false, reason: 'empty-segment' };
    if (segment === '.') return { ok: false, reason: 'dot-segment' };
    if (segment === '..') return { ok: false, reason: 'parent-segment' };
    if (segment.includes(':')) return { ok: false, reason: 'colon-segment' };
  }
  return { ok: true, path: segments.join('/') };
}

/**
 * Classify a relative path for migration.
 * Exclusion is by path name only; file content is never inspected.
 *   class:'safe'   — path name allowed, may be copied (content is not vetted:
 *                    any secret material inside is copied byte-for-byte)
 *   class:'secret' — relative path name matches the existing shall-backup
 *                    default secret-path denylist; never read or copied (only
 *                    the path + rule id are reported)
 *   class:'unsafe' — would escape the root / is cross-platform dangerous;
 *                    blocks the whole plan
 */
export function classifyCompatPath(input) {
  const normalised = normaliseCompatRelativePath(input);
  if (!normalised.ok) {
    return { path: typeof input === 'string' ? input : null, class: 'unsafe', migratable: false, exclusion: `path-${normalised.reason}`, reason: normalised.reason };
  }
  let rule = null;
  try { rule = isDefaultSecretPath(normalised.path); } catch { rule = 'invalid-path'; }
  // The shall-backup directory rules (e.g. `.../.ssh/`, `.../secrets/`) need a
  // trailing separator to match. A directory entry arrives without one, so also
  // probe a hypothetical child: this keeps `.ssh`/`secrets` directories excluded
  // before they are ever descended into. A safe file name stays safe.
  if (!rule) {
    try { rule = isDefaultSecretPath(`${normalised.path}/__probe__`); } catch { rule = null; }
  }
  if (rule) {
    return { path: normalised.path, class: 'secret', migratable: false, exclusion: rule, reason: null };
  }
  return { path: normalised.path, class: 'safe', migratable: true, exclusion: null, reason: null };
}

function absInside(rootDir, relPath) {
  if (typeof rootDir !== 'string' || rootDir.length === 0) throw new TypeError('rootDir is required');
  const absoluteRoot = resolve(rootDir);
  const absolute = join(absoluteRoot, ...relPath.split('/'));
  const rel = relative(absoluteRoot, absolute);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('path escapes root');
  return absolute;
}

function sha256FileSync(path) {
  const fd = openSync(path, 'r');
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead;
    while ((bytesRead = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytesRead));
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

/**
 * Scan a legacy data dir read-only into manifest entries.
 * - sorted, deterministic paths;
 * - regular files carry size + sha256 + permission bits;
 * - directories carry permission bits;
 * - paths whose relative name matches the shall-backup secret-path denylist
 *   are excluded and never read (path-name based only; content is NOT scanned);
 *   every other regular file is read, hashed and copied byte-for-byte whatever
 *   its content contains;
 * - any symlink / special file / unsafe path is recorded in `blocked`
 *   (the plan then refuses to execute rather than silently dropping data).
 */
export function scanVanthorTree(sourceDir, { maxEntries = 100_000, maxBytes = 64 * 1024 ** 3 } = {}) {
  if (typeof sourceDir !== 'string' || !isAbsolute(sourceDir)) throw new TypeError('sourceDir must be an absolute path');
  const entries = [];
  const excluded = [];
  const blocked = [];
  let totalBytes = 0;
  let seen = 0;
  let limitHit = false;

  const walk = (absDir, relDir) => {
    let names;
    try { names = readdirSync(absDir); } catch {
      blocked.push({ path: relDir === '' ? '.' : relDir, code: VANTHOR_COMPAT_CODES.SOURCE_UNREADABLE });
      return;
    }
    names.sort(compareStrings);
    for (const name of names) {
      if (limitHit) return;
      const rel = relDir === '' ? name : `${relDir}/${name}`;
      const classification = classifyCompatPath(rel);
      if (classification.class === 'unsafe') {
        blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.TRAVERSAL_REFUSED, reason: classification.reason });
        continue;
      }
      if (classification.class === 'secret') {
        excluded.push({ path: rel, rule: classification.exclusion });
        continue;
      }
      seen += 1;
      if (seen > maxEntries) {
        blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.PLAN_LIMIT_EXCEEDED });
        limitHit = true;
        return;
      }
      const abs = join(absDir, name);
      let stat;
      try { stat = lstatSync(abs); } catch {
        blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.SOURCE_UNREADABLE });
        continue;
      }
      if (stat.isSymbolicLink()) {
        blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.SYMLINK_REFUSED });
        continue;
      }
      if (stat.isDirectory()) {
        entries.push({ path: rel, type: 'dir', mode: stat.mode & 0o777 });
        walk(abs, rel);
        continue;
      }
      if (stat.isFile()) {
        totalBytes += stat.size;
        if (totalBytes > maxBytes) {
          blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.PLAN_LIMIT_EXCEEDED });
          limitHit = true;
          return;
        }
        let digest;
        try { digest = sha256FileSync(abs); } catch {
          blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.SOURCE_UNREADABLE });
          continue;
        }
        let statAfter;
        try { statAfter = lstatSync(abs); } catch {
          blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.SOURCE_CHANGED });
          continue;
        }
        if (statAfter.isSymbolicLink() || !statAfter.isFile() || statAfter.size !== stat.size) {
          blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.SOURCE_CHANGED });
          continue;
        }
        entries.push({ path: rel, type: 'file', mode: stat.mode & 0o777, size: stat.size, sha256: digest });
        continue;
      }
      blocked.push({ path: rel, code: VANTHOR_COMPAT_CODES.SPECIAL_FILE_REFUSED });
    }
  };

  walk(sourceDir, '');
  entries.sort((a, b) => compareStrings(a.path, b.path));
  excluded.sort((a, b) => compareStrings(a.path, b.path));
  blocked.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.code, b.code));
  return {
    entries, excluded, blocked,
    counts: {
      directories: entries.filter((entry) => entry.type === 'dir').length,
      files: entries.filter((entry) => entry.type === 'file').length,
      bytes: entries.reduce((sum, entry) => sum + (entry.type === 'file' ? entry.size : 0), 0),
      excluded: excluded.length,
      blocked: blocked.length,
    },
  };
}

function canonicalEntryTuples(entries) {
  return [...entries]
    .map((entry) => [entry.path, entry.type, entry.mode, entry.type === 'file' ? entry.size : null, entry.type === 'file' ? entry.sha256 : null])
    .sort((a, b) => compareStrings(a[0], b[0]));
}

/** Stable digest of a manifest's entries (path/type/mode/size/sha256). */
export function migrationEntriesDigest(entries) {
  return createHash('sha256').update(JSON.stringify(canonicalEntryTuples(entries))).digest('hex');
}

/** Deterministic plan id derived from source, target and manifest entries. */
export function computeMigrationPlanId({ sourceDir, targetDir, entries }) {
  const payload = JSON.stringify({ v: 1, sourceDir, targetDir, entries: canonicalEntryTuples(entries) });
  return `mig_${createHash('sha256').update(payload).digest('hex').slice(0, 24)}`;
}

function rootIsOverlapping(sourceDir, targetDir) {
  const source = resolve(sourceDir);
  const target = resolve(targetDir);
  if (source === target) return 'same';
  const sourceToTarget = relative(source, target);
  if (sourceToTarget === '' || (!sourceToTarget.startsWith('..') && !isAbsolute(sourceToTarget))) return 'target-inside-source';
  const targetToSource = relative(target, source);
  if (targetToSource === '' || (!targetToSource.startsWith('..') && !isAbsolute(targetToSource))) return 'source-inside-target';
  return null;
}

function isFilesystemRoot(path) {
  return resolve(path) === parse(resolve(path)).root;
}

function emptyPlanCounts() {
  return { directories: 0, files: 0, bytes: 0, excluded: 0, blocked: 0 };
}

/**
 * Build a side-effect-free migration plan.
 *
 * Default source: the platform's legacy stable data dir (when no data-dir
 * override env is set). Default target: the canonical Vanthor data dir
 * (or VANTHOR_DATA_DIR / SHALL_DATA_DIR when that override is explicit).
 *
 * Statuses:
 *   'ready'                    — safe entries found; pass to executeVanthor...
 *   'no-legacy-source'         — fresh install: nothing to migrate
 *   'no-safe-entries'          — legacy dir exists but only secret/empty data
 *   'explicit-data-dir-in-use' — env override in effect; caller must pass
 *                                explicit sourceDir/targetDir to plan a move
 *   'blocked'                  — code/blocked describe why nothing will run
 *
 * The plan never writes, creates or deletes anything.
 */
export function planVanthorDataMigration(options = {}) {
  if (!isRecord(options)) throw new TypeError('options must be an object');
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const paths = platformCompatPaths({ platform, env, home });
  const resolved = resolveDataDirCompat({ platform, env, home });
  const sourceExplicit = options.sourceDir !== undefined && options.sourceDir !== null;
  const targetExplicit = options.targetDir !== undefined && options.targetDir !== null;
  const sourceDir = sourceExplicit ? resolve(String(options.sourceDir)) : paths.legacy.find((profile) => profile.id === 'stable').dataDir;
  const targetDir = targetExplicit ? resolve(String(options.targetDir)) : resolved.dataDir;
  const sourceKind = sourceExplicit ? 'explicit' : 'legacy-default';
  const generatedAt = timestamp(clock);

  const base = {
    schema: MIGRATION_PLAN_SCHEMA,
    version: VANTHOR_DATA_COMPAT_VERSION,
    generatedAt,
    status: 'blocked',
    code: null,
    sourceDir,
    targetDir,
    sourceKind,
    entries: [],
    excluded: [],
    blocked: [],
    counts: emptyPlanCounts(),
    targetState: 'unknown',
  };
  const finish = (fields) => ({ ...base, ...fields });

  // An explicit data-dir override (VANTHOR_ or legacy SHALL_) is honoured as-is;
  // no automatic platform-default migration is invented for an operator choice.
  if (!sourceExplicit && !targetExplicit && resolved.explicitOverride) {
    return finish({ status: 'explicit-data-dir-in-use', code: null, dataDir: resolved.dataDir, dataDirSource: resolved.source, note: 'pass sourceDir and targetDir explicitly to plan a migration for an overridden data dir' });
  }
  if (isFilesystemRoot(sourceDir) || isFilesystemRoot(targetDir)) {
    return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.ROOT_PATH_REFUSED });
  }
  const overlap = rootIsOverlapping(sourceDir, targetDir);
  if (overlap === 'same') return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.SOURCE_EQUALS_TARGET });
  if (overlap) return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.PATH_OVERLAP });

  let sourceStat;
  try { sourceStat = lstatOrNull(sourceDir); } catch {
    return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.SOURCE_UNREADABLE });
  }
  if (sourceStat && !sourceExplicit) {
    // The default legacy source sits under <base>/<profile>/data. lstat(data)
    // does not reveal a symlinked <profile> dir, so check the profile root too.
    const legacyProfile = paths.legacy.find((profile) => profile.id === 'stable');
    try {
      const appRootStat = lstatSync(legacyProfile.appRoot);
      if (appRootStat.isSymbolicLink()) return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.SYMLINK_REFUSED });
    } catch { /* appRoot missing is handled by sourceStat below */ }
  }
  if (!sourceStat) {
    return finish({
      status: sourceExplicit ? 'blocked' : 'no-legacy-source',
      code: sourceExplicit ? VANTHOR_COMPAT_CODES.SOURCE_MISSING : null,
    });
  }
  if (sourceStat.isSymbolicLink()) return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.SYMLINK_REFUSED });
  if (!sourceStat.isDirectory()) return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.SOURCE_UNSAFE });

  let targetStat;
  try { targetStat = lstatOrNull(targetDir); } catch {
    return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.TARGET_UNSAFE });
  }
  let targetState = 'absent';
  if (targetStat) {
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.TARGET_UNSAFE, targetState: 'unsafe' });
    }
    try { targetState = readdirSync(targetDir).length === 0 ? 'empty-dir' : 'directory'; } catch {
      return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.TARGET_UNSAFE, targetState: 'unsafe' });
    }
  }

  let scan;
  try {
    scan = scanVanthorTree(sourceDir, { maxEntries: options.maxEntries, maxBytes: options.maxBytes });
  } catch {
    return finish({ status: 'blocked', code: VANTHOR_COMPAT_CODES.SOURCE_UNREADABLE, targetState });
  }

  if (scan.blocked.length > 0) {
    return finish({
      status: 'blocked',
      code: scan.blocked[0].code,
      entries: scan.entries,
      excluded: scan.excluded,
      blocked: scan.blocked,
      counts: scan.counts,
      targetState,
    });
  }
  if (scan.entries.length === 0) {
    return finish({
      status: 'no-safe-entries',
      code: null,
      excluded: scan.excluded,
      counts: scan.counts,
      targetState,
      note: 'no safe non-secret data entries were found; the legacy dir is left untouched',
    });
  }

  const planId = computeMigrationPlanId({ sourceDir, targetDir, entries: scan.entries });
  return finish({
    status: 'ready',
    code: null,
    planId,
    entries: scan.entries,
    excluded: scan.excluded,
    counts: scan.counts,
    targetState,
    note: 'legacy source is read-only; only safe non-secret entries are copied and verified',
  });
}

// ---------------------------------------------------------------------------
// 5. Manifest verification, work paths, migration execution
// ---------------------------------------------------------------------------

/**
 * Verify that `dir` contains every manifest entry with the exact type, size,
 * sha256 (files) and permission bits. Symlinks are never followed. Extra
 * files in `dir` are ignored (idempotent "already migrated + new app data"
 * remains valid); only the planned manifest is checked.
 */
export function verifyTreeManifest(dir, entries, { checkMode = process.platform !== 'win32' } = {}) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) throw new TypeError('dir must be an absolute path');
  if (!Array.isArray(entries)) throw new TypeError('entries must be an array');
  const issues = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.path !== 'string' || classifyCompatPath(entry.path).class !== 'safe') {
      issues.push({ path: entry && typeof entry.path === 'string' ? entry.path : null, code: 'invalid-entry' });
      continue;
    }
    const abs = join(dir, ...entry.path.split('/'));
    let stat;
    try { stat = lstatSync(abs); } catch { issues.push({ path: entry.path, code: 'missing' }); continue; }
    if (entry.type === 'dir') {
      if (stat.isSymbolicLink() || !stat.isDirectory()) { issues.push({ path: entry.path, code: 'not-directory' }); continue; }
      if (checkMode && (stat.mode & 0o777) !== entry.mode) issues.push({ path: entry.path, code: 'mode-mismatch' });
    } else if (entry.type === 'file') {
      if (stat.isSymbolicLink() || !stat.isFile()) { issues.push({ path: entry.path, code: 'not-file' }); continue; }
      if (stat.size !== entry.size) issues.push({ path: entry.path, code: 'size-mismatch' });
      else {
        let digest;
        try { digest = sha256FileSync(abs); } catch { issues.push({ path: entry.path, code: 'unreadable' }); continue; }
        if (digest !== entry.sha256) issues.push({ path: entry.path, code: 'sha256-mismatch' });
      }
      if (checkMode && (stat.mode & 0o777) !== entry.mode) issues.push({ path: entry.path, code: 'mode-mismatch' });
    } else {
      issues.push({ path: entry.path, code: 'invalid-entry' });
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Deterministic work-file locations sitting beside the target data dir
 * (same filesystem for an atomic rename). The tag is derived from the
 * absolute target path, so multiple explicit/isolated targets never collide.
 */
export function vanthorCompatWorkPaths(targetDir) {
  if (typeof targetDir !== 'string' || targetDir.length === 0) throw new TypeError('targetDir must be a non-empty string');
  const absTarget = resolve(targetDir);
  const tag = createHash('sha256').update(absTarget).digest('hex').slice(0, 12);
  const workDir = dirname(absTarget);
  return {
    workDir,
    targetDir: absTarget,
    journalPath: join(workDir, `.vanthor-data-compat.${tag}.journal.json`),
    stagingPath: join(workDir, `.vanthor-data-compat.${tag}.staging`),
    lockPath: join(workDir, `.vanthor-data-compat.${tag}.lock`),
  };
}

function ensureWorkDir(workDir) {
  const stat = lstatOrNull(workDir);
  if (stat) return stat.isSymbolicLink() || !stat.isDirectory() ? { ok: false, code: VANTHOR_COMPAT_CODES.TARGET_UNSAFE } : { ok: true };
  try {
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    chmodSync(workDir, 0o700);
    return { ok: true };
  } catch { return { ok: false, code: VANTHOR_COMPAT_CODES.PREFLIGHT_FAILED }; }
}

function writeJournal(journalPath, document) {
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const tmp = `${journalPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try {
    chmodSync(tmp, 0o600);
    renameSync(tmp, journalPath);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup of our own temp file */ }
    throw error;
  }
}

function readJournalIfExists(journalPath) {
  const stat = lstatOrNull(journalPath);
  if (!stat) return { journal: null };
  if (stat.isSymbolicLink() || !stat.isFile()) return { error: VANTHOR_COMPAT_CODES.JOURNAL_CORRUPT };
  let parsed;
  try { parsed = JSON.parse(readFileSync(journalPath, 'utf8')); } catch { return { error: VANTHOR_COMPAT_CODES.JOURNAL_CORRUPT }; }
  if (!isRecord(parsed) || parsed.schema !== MIGRATION_JOURNAL_SCHEMA || parsed.version !== VANTHOR_DATA_COMPAT_VERSION) return { error: VANTHOR_COMPAT_CODES.JOURNAL_CORRUPT };
  return { journal: parsed };
}

function lockedResult() {
  return { acquired: false, status: 'locked', code: VANTHOR_COMPAT_CODES.LOCKED };
}

/** Same filesystem object? dev+ino must both be present and equal (a zero ino fails closed). */
function sameLockIdentity(left, right) {
  return Boolean(left && right)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.ino !== 0;
}

/**
 * Observe a lock without modifying it:
 *   'missing' — no entry (released/never created): the caller may retry
 *   'live'    — valid document whose pid is alive (EPERM counts as alive)
 *   'stale'   — valid document whose pid is confirmed dead
 *   'unsafe'  — symlink / non-file / malformed document / unreadable: fail closed
 */
function probeLock(lockPath) {
  let stat;
  try { stat = lstatOrNull(lockPath); } catch { return { state: 'unsafe' }; }
  if (!stat) return { state: 'missing' };
  if (stat.isSymbolicLink() || !stat.isFile()) return { state: 'unsafe' };
  let document = null;
  try { document = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { document = null; }
  if (!isRecord(document) || !Number.isInteger(document.pid) || document.pid <= 0) return { state: 'unsafe' };
  let alive = true;
  try { process.kill(document.pid, 0); } catch (probeError) { alive = Boolean(probeError && probeError.code === 'EPERM'); }
  return { state: alive ? 'live' : 'stale', stat, document };
}

/**
 * Acquire the exclusive migration lock.
 *
 * Fast path: create the lock atomically (`wx`, mode 0600) and write the owner
 * document. A live, malformed, symlink or foreign lock fails closed.
 *
 * Stale reclaim (VSA-F2): only the holder of a separately created reclaim
 * guard (`<lock>.reclaim`, `wx`, mode 0600) may remove a stale lock. Under
 * the guard the lock is re-observed, its dev/ino identity is compared
 * immediately before the single unlink of the exact stale inode, and only
 * then is the normal `wx` creation retried. A second reclaimer that loses the
 * guard race fails closed (`locked`) instead of unlinking a fresh live lock;
 * on a retry it observes the winner's live lock and stays blocked. A guard
 * left behind by a crashed reclaimer is fail-closed and needs operator
 * cleanup only after confirming no migration is running.
 *
 * `hooks.beforeLockReclaim` (when supplied) runs after a stale lock was
 * observed and before taking the reclaim guard. It exists only for
 * deterministic concurrency tests.
 */
function acquireLock(lockPath, planId, clock, hooks = {}) {
  const guardPath = `${lockPath}.reclaim`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let lockFd = null;
    try {
      lockFd = openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if (!error || error.code !== 'EEXIST') return { acquired: false, status: 'failed', code: VANTHOR_COMPAT_CODES.PREFLIGHT_FAILED };
      lockFd = null;
    }
    if (lockFd !== null) {
      try {
        try {
          writeFileSync(lockFd, JSON.stringify({ pid: process.pid, planId, at: timestamp(clock) }));
          fsyncSync(lockFd);
        } finally { closeSync(lockFd); }
      } catch {
        try { unlinkSync(lockPath); } catch { /* best-effort cleanup of our own new lock */ }
        return { acquired: false, status: 'failed', code: VANTHOR_COMPAT_CODES.PREFLIGHT_FAILED };
      }
      try { chmodSync(lockPath, 0o600); } catch { /* mode best-effort on platforms without chmod */ }
      return { acquired: true };
    }

    const observed = probeLock(lockPath);
    if (observed.state === 'missing') continue;
    if (observed.state !== 'stale') return lockedResult();

    if (typeof hooks.beforeLockReclaim === 'function') hooks.beforeLockReclaim({ lockPath });

    let guardFd = null;
    try {
      guardFd = openSync(guardPath, 'wx', 0o600);
    } catch (guardError) {
      if (guardError && guardError.code === 'EEXIST') return lockedResult();
      return { acquired: false, status: 'failed', code: VANTHOR_COMPAT_CODES.PREFLIGHT_FAILED };
    }
    try {
      try {
        writeFileSync(guardFd, JSON.stringify({ pid: process.pid, at: timestamp(clock) }));
        fsyncSync(guardFd);
      } catch { /* the guard exists; the re-observe below decides, and finally removes it */ }
      try { chmodSync(guardPath, 0o600); } catch { /* best-effort */ }

      // Re-observe UNDER the guard: the lock may have been replaced while we
      // were racing another process. A fresh live lock is never unlinked.
      const current = probeLock(lockPath);
      if (current.state === 'missing') continue; // loop retries the atomic wx creation
      if (current.state !== 'stale') return lockedResult();

      // Recheck the identity immediately before the one unlink: only the exact
      // stale dev/ino observed under the guard may be removed.
      let confirm;
      try { confirm = lstatSync(lockPath); } catch { return lockedResult(); }
      if (confirm.isSymbolicLink() || !confirm.isFile() || !sameLockIdentity(confirm, current.stat)) return lockedResult();
      try { unlinkSync(lockPath); } catch { return lockedResult(); }
      // Next iteration creates our own lock with wx; if another process wins
      // that creation we observe its live lock and return 'locked'.
    } finally {
      try { closeSync(guardFd); } catch { /* already closed */ }
      try { unlinkSync(guardPath); } catch { /* our guard; best effort if already removed */ }
    }
  }
  return lockedResult();
}

function releaseLock(lockPath) {
  try {
    const stat = lstatOrNull(lockPath);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
    const document = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (isRecord(document) && document.pid === process.pid) unlinkSync(lockPath);
  } catch { /* a leftover lock is reclaimed only when its pid is dead */ }
}

function validatePlanForExecution(plan) {
  if (!isRecord(plan) || plan.schema !== MIGRATION_PLAN_SCHEMA || plan.version !== VANTHOR_DATA_COMPAT_VERSION) return VANTHOR_COMPAT_CODES.INVALID_PLAN;
  if (typeof plan.sourceDir !== 'string' || !isAbsolute(plan.sourceDir)) return VANTHOR_COMPAT_CODES.INVALID_PLAN;
  if (typeof plan.targetDir !== 'string' || !isAbsolute(plan.targetDir)) return VANTHOR_COMPAT_CODES.INVALID_PLAN;
  if (!Array.isArray(plan.entries) || !Array.isArray(plan.excluded) || !Array.isArray(plan.blocked)) return VANTHOR_COMPAT_CODES.INVALID_PLAN;
  if (isFilesystemRoot(plan.sourceDir) || isFilesystemRoot(plan.targetDir)) return VANTHOR_COMPAT_CODES.ROOT_PATH_REFUSED;
  const overlap = rootIsOverlapping(plan.sourceDir, plan.targetDir);
  if (overlap === 'same') return VANTHOR_COMPAT_CODES.SOURCE_EQUALS_TARGET;
  if (overlap) return VANTHOR_COMPAT_CODES.PATH_OVERLAP;

  const paths = new Set();
  for (const entry of plan.entries) {
    if (!isRecord(entry) || typeof entry.path !== 'string' || paths.has(entry.path)) return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
    paths.add(entry.path);
    if (classifyCompatPath(entry.path).class !== 'safe') return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
    if (entry.type !== 'dir' && entry.type !== 'file') return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
    if (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777) return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
    if (entry.type === 'file') {
      if (!Number.isInteger(entry.size) || entry.size < 0) return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
      if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
    }
  }
  if (plan.planId !== computeMigrationPlanId({ sourceDir: plan.sourceDir, targetDir: plan.targetDir, entries: plan.entries })) {
    return VANTHOR_COMPAT_CODES.PLAN_INTEGRITY;
  }
  return null;
}

function completedJournal(plan, work, existing, clock) {
  const now = timestamp(clock);
  return {
    schema: MIGRATION_JOURNAL_SCHEMA,
    version: VANTHOR_DATA_COMPAT_VERSION,
    planId: plan.planId,
    sourceDir: plan.sourceDir,
    targetDir: plan.targetDir,
    stagingDir: work.stagingPath,
    phase: 'complete',
    entries: plan.entries,
    excluded: Array.isArray(plan.excluded) ? plan.excluded : [],
    progress: existing && isRecord(existing.progress) ? existing.progress : {},
    attempts: existing && Number.isInteger(existing.attempts) ? existing.attempts : 0,
    createdAt: existing && typeof existing.createdAt === 'string' ? existing.createdAt : now,
    updatedAt: now,
    completedAt: now,
  };
}

function depthOf(path) {
  return path.split('/').length;
}

/**
 * Move our own uncommitted staging + journal aside (never delete) when a new
 * plan supersedes an abandoned partial run. Only called after proving the
 * target is absent or empty, so nothing user-visible is affected.
 */
function quarantineStaleWork(work) {
  const suffix = `.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
  const stagingStat = lstatOrNull(work.stagingPath);
  if (stagingStat) {
    if (stagingStat.isSymbolicLink() || !stagingStat.isDirectory()) return { ok: false, code: VANTHOR_COMPAT_CODES.STAGING_UNSAFE };
    renameSync(work.stagingPath, `${work.stagingPath}${suffix}`);
  }
  const journalStat = lstatOrNull(work.journalPath);
  if (journalStat) {
    if (journalStat.isSymbolicLink() || !journalStat.isFile()) return { ok: false, code: VANTHOR_COMPAT_CODES.JOURNAL_CORRUPT };
    renameSync(work.journalPath, `${work.journalPath}${suffix}`);
  }
  return { ok: true };
}

function runLocked(plan, ctx) {
  const { sourceDir, targetDir, work, hooks, clock, checkMode, base } = ctx;
  const entries = plan.entries;
  const dirEntries = entries.filter((entry) => entry.type === 'dir').sort((a, b) => depthOf(a.path) - depthOf(b.path) || compareStrings(a.path, b.path));
  const fileEntries = entries.filter((entry) => entry.type === 'file').sort((a, b) => compareStrings(a.path, b.path));
  const bytes = fileEntries.reduce((sum, entry) => sum + entry.size, 0);
  const excludedCount = Array.isArray(plan.excluded) ? plan.excluded.length : 0;
  const resultCounts = (copied, verifiedExisting) => ({
    entries: entries.length,
    directories: dirEntries.length,
    files: fileEntries.length,
    bytes,
    copied,
    verifiedExisting,
    excluded: excludedCount,
  });
  let phase = 'preflight';
  const journalPath = work.journalPath;
  const fail = (status, code, extra = {}) => ({
    ...base, ok: false, status, code, migrated: false, phase, journalPath, resumable: status === 'failed', ...extra,
  });

  try {
    // The source root itself must still be a real directory, never a symlink.
    let sourceStat;
    try { sourceStat = lstatSync(sourceDir); } catch { return fail('blocked', VANTHOR_COMPAT_CODES.SOURCE_MISSING); }
    if (sourceStat.isSymbolicLink()) return fail('blocked', VANTHOR_COMPAT_CODES.SYMLINK_REFUSED);
    if (!sourceStat.isDirectory()) return fail('blocked', VANTHOR_COMPAT_CODES.SOURCE_UNSAFE);

    let targetStat = lstatOrNull(targetDir);
    if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
      return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_UNSAFE);
    }
    let targetEmpty = !targetStat;
    if (targetStat) {
      try { targetEmpty = readdirSync(targetDir).length === 0; } catch { return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_UNSAFE); }
    }

    const journalRead = readJournalIfExists(journalPath);
    if (journalRead.error) return fail('blocked', journalRead.error);
    let journal = journalRead.journal;
    if (journal && journal.planId !== plan.planId) {
      // A new plan supersedes an abandoned partial run. Only safe when nothing
      // was committed to the target yet (absent or empty): quarantine our own
      // staging + journal (rename, never delete) and restart cleanly. A
      // completed/foreign target (or a completed journal) is refused instead.
      if (journal.phase === 'complete' || !targetEmpty) return fail('blocked', VANTHOR_COMPAT_CODES.JOURNAL_MISMATCH);
      const quarantined = quarantineStaleWork(work);
      if (!quarantined.ok) return fail('blocked', quarantined.code);
      journal = null;
    }
    if (journal) {
      if (journal.sourceDir !== sourceDir || journal.targetDir !== targetDir || journal.stagingDir !== work.stagingPath) {
        return fail('blocked', VANTHOR_COMPAT_CODES.JOURNAL_MISMATCH);
      }
      if (!Array.isArray(journal.entries) || migrationEntriesDigest(journal.entries) !== migrationEntriesDigest(entries)) {
        return fail('blocked', VANTHOR_COMPAT_CODES.JOURNAL_MISMATCH);
      }
      if (!['staging', 'staged', 'committing', 'complete'].includes(journal.phase)) return fail('blocked', VANTHOR_COMPAT_CODES.JOURNAL_CORRUPT);
    }
    const finishAlreadyMigrated = () => {
      try { writeJournal(journalPath, completedJournal(plan, work, journal, clock)); } catch { /* convenience record only */ }
      return {
        ...base, ok: true, status: 'already-migrated', migrated: false, verified: true, phase: 'complete',
        counts: resultCounts(0, fileEntries.length), journalPath,
      };
    };

    if (journal && journal.phase === 'complete') {
      if (!targetStat || !verifyTreeManifest(targetDir, entries, { checkMode }).ok) {
        return fail('failed', VANTHOR_COMPAT_CODES.TARGET_VERIFY_FAILED);
      }
      return finishAlreadyMigrated();
    }
    if (targetStat && verifyTreeManifest(targetDir, entries, { checkMode }).ok) {
      // Previous run renamed staging onto target but stopped before recording
      // completion, or the journal was lost. Data is fully verified: no-op.
      return finishAlreadyMigrated();
    }
    if (targetStat) {
      let empty = false;
      try { empty = readdirSync(targetDir).length === 0; } catch { return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_UNSAFE); }
      if (!empty) return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_NOT_EMPTY);
    }

    // Staging dir: created once, reused only when the journal proves it is ours.
    let stagingStat = lstatOrNull(work.stagingPath);
    if (stagingStat && (stagingStat.isSymbolicLink() || !stagingStat.isDirectory())) {
      return fail('blocked', VANTHOR_COMPAT_CODES.STAGING_UNSAFE);
    }
    if (stagingStat && !journal) return fail('blocked', VANTHOR_COMPAT_CODES.STAGING_CONFLICT);
    if (!stagingStat) {
      mkdirSync(work.stagingPath, { mode: 0o700 });
      stagingStat = lstatSync(work.stagingPath);
    }
    chmodSync(work.stagingPath, 0o700);

    const now = timestamp(clock);
    if (!journal) {
      journal = {
        schema: MIGRATION_JOURNAL_SCHEMA,
        version: VANTHOR_DATA_COMPAT_VERSION,
        planId: plan.planId,
        sourceDir,
        targetDir,
        stagingDir: work.stagingPath,
        phase: 'staging',
        entries,
        excluded: Array.isArray(plan.excluded) ? plan.excluded : [],
        progress: {},
        createdAt: now,
        updatedAt: now,
        attempts: 0,
      };
    }
    journal.entries = entries;
    journal.excluded = Array.isArray(plan.excluded) ? plan.excluded : [];
    journal.attempts = (Number.isInteger(journal.attempts) ? journal.attempts : 0) + 1;
    journal.updatedAt = now;
    if (journal.phase === 'committing') journal.phase = 'staged';
    if (!isRecord(journal.progress)) journal.progress = {};
    if (journal.phase !== 'staged') journal.phase = 'staging';
    writeJournal(journalPath, journal);

    phase = 'staging';

    // Directories first (parents before children). Only our staging tree is chmod'ed.
    for (const entry of dirEntries) {
      const abs = absInside(work.stagingPath, entry.path);
      const stat = lstatOrNull(abs);
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) return fail('failed', VANTHOR_COMPAT_CODES.STAGING_UNSAFE);
      if (!stat) mkdirSync(abs, { mode: 0o700 });
      chmodSync(abs, entry.mode);
    }

    let copied = 0;
    let verifiedExisting = 0;
    for (const entry of fileEntries) {
      const dest = absInside(work.stagingPath, entry.path);
      const stat = lstatOrNull(dest);
      if (stat && (stat.isSymbolicLink() || !stat.isFile())) return fail('failed', VANTHOR_COMPAT_CODES.STAGING_UNSAFE);

      let alreadyVerified = false;
      if (stat && stat.size === entry.size) {
        try {
          alreadyVerified = sha256FileSync(dest) === entry.sha256 && (!checkMode || (stat.mode & 0o777) === entry.mode);
        } catch { alreadyVerified = false; }
      }
      if (alreadyVerified) {
        verifiedExisting += 1;
        journal.progress[entry.path] = { sha256: entry.sha256, size: entry.size, mode: entry.mode };
        continue;
      }

      if (typeof hooks.beforeCopy === 'function') hooks.beforeCopy(entry.path);

      const src = absInside(sourceDir, entry.path);
      let srcStat;
      try { srcStat = lstatSync(src); } catch { return fail('failed', VANTHOR_COMPAT_CODES.SOURCE_CHANGED); }
      if (srcStat.isSymbolicLink()) return fail('blocked', VANTHOR_COMPAT_CODES.SYMLINK_REFUSED);
      if (!srcStat.isFile()) return fail('blocked', VANTHOR_COMPAT_CODES.SOURCE_CHANGED);

      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      copyFileSync(src, dest); // overwrites only a staging file we verified is a regular file
      chmodSync(dest, entry.mode);

      const copyStat = lstatSync(dest);
      if (copyStat.isSymbolicLink() || !copyStat.isFile() || copyStat.size !== entry.size) {
        return fail('failed', VANTHOR_COMPAT_CODES.COPY_VERIFY_FAILED);
      }
      if (sha256FileSync(dest) !== entry.sha256) return fail('failed', VANTHOR_COMPAT_CODES.COPY_VERIFY_FAILED);
      if (checkMode && (copyStat.mode & 0o777) !== entry.mode) return fail('failed', VANTHOR_COMPAT_CODES.COPY_VERIFY_FAILED);

      copied += 1;
      journal.progress[entry.path] = { sha256: entry.sha256, size: entry.size, mode: entry.mode };
      journal.phase = 'staging';
      journal.updatedAt = timestamp(clock);
      writeJournal(journalPath, journal);

      if (typeof hooks.afterCopy === 'function') hooks.afterCopy(entry.path);
    }

    // Everything in staging must match the manifest before we commit.
    phase = 'verify';
    const stagingVerify = verifyTreeManifest(work.stagingPath, entries, { checkMode });
    if (!stagingVerify.ok) {
      return fail('failed', VANTHOR_COMPAT_CODES.COPY_VERIFY_FAILED, { issues: stagingVerify.issues.slice(0, 20) });
    }
    // The legacy source is read-only: prove it still matches the manifest.
    const sourceVerify = verifyTreeManifest(sourceDir, entries, { checkMode: false });
    if (!sourceVerify.ok) {
      return fail('blocked', VANTHOR_COMPAT_CODES.SOURCE_CHANGED, { issues: sourceVerify.issues.slice(0, 20) });
    }

    journal.phase = 'staged';
    journal.updatedAt = timestamp(clock);
    writeJournal(journalPath, journal);
    if (typeof hooks.beforeCommit === 'function') hooks.beforeCommit({ planId: plan.planId, entries: entries.length });

    phase = 'commit';
    const targetNow = lstatOrNull(targetDir);
    if (targetNow) {
      if (targetNow.isSymbolicLink() || !targetNow.isDirectory()) return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_UNSAFE);
      if (verifyTreeManifest(targetDir, entries, { checkMode }).ok) {
        journal.phase = 'complete';
        journal.completedAt = timestamp(clock);
        journal.updatedAt = journal.completedAt;
        writeJournal(journalPath, journal);
        return { ...base, ok: true, status: 'already-migrated', migrated: false, verified: true, phase: 'complete', counts: resultCounts(0, fileEntries.length), journalPath };
      }
      let empty = false;
      try { empty = readdirSync(targetDir).length === 0; } catch { return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_UNSAFE); }
      if (!empty) return fail('blocked', VANTHOR_COMPAT_CODES.TARGET_NOT_EMPTY);
      rmdirSync(targetDir); // empty directory only; never recursively deletes anything
    }
    journal.phase = 'committing';
    journal.updatedAt = timestamp(clock);
    writeJournal(journalPath, journal);

    // Atomic commit: staging and target share the target's parent filesystem.
    renameSync(work.stagingPath, targetDir);
    if (typeof hooks.afterCommit === 'function') hooks.afterCommit({ planId: plan.planId, targetDir });

    const finalVerify = verifyTreeManifest(targetDir, entries, { checkMode });
    if (!finalVerify.ok) {
      return fail('failed', VANTHOR_COMPAT_CODES.TARGET_VERIFY_FAILED, { issues: finalVerify.issues.slice(0, 20) });
    }
    journal.phase = 'complete';
    journal.completedAt = timestamp(clock);
    journal.updatedAt = journal.completedAt;
    writeJournal(journalPath, journal);

    return {
      ...base, ok: true, status: 'migrated', migrated: true, verified: true, phase: 'complete',
      counts: resultCounts(copied, verifiedExisting), journalPath,
    };
  } catch (error) {
    const code = phase === 'commit'
      ? VANTHOR_COMPAT_CODES.COMMIT_FAILED
      : phase === 'preflight'
        ? VANTHOR_COMPAT_CODES.PREFLIGHT_FAILED
        : VANTHOR_COMPAT_CODES.COPY_FAILED;
    return {
      ...base, ok: false, status: 'failed', code, migrated: false, phase, resumable: true, journalPath,
      detailCode: error && typeof error.code === 'string' ? error.code : null,
    };
  }
}

/**
 * Execute a plan returned by planVanthorDataMigration.
 *
 * The returned object is structured, JSON-serialisable metadata only (paths,
 * hashes, counts, codes); it never carries file bytes or environment values:
 *   { ok, status, code?, planId, sourceDir, targetDir, phase, migrated,
 *     verified?, resumable?, counts:{entries,directories,files,bytes,copied,
 *     verifiedExisting,excluded}, journalPath? }
 *
 * Guarantees:
 *   - legacy source is never written/deleted/renamed (verified again before commit);
 *   - only manifest entries whose path name class is 'safe' are copied into a
 *     staging dir. The classification is a path-name denylist only: content is
 *     not scanned and non-denylisted files are copied byte-for-byte;
 *   - every staged file is size + sha256 + mode verified; target is verified
 *     again after the atomic rename;
 *   - existing non-empty target is refused unless it already matches the manifest;
 *   - an interrupted run leaves the journal + staging dir and resumes on the
 *     next call (already-verified staged files are not re-copied);
 *   - an exclusive wx lock with a serialized, inode-checked stale-pid reclaim
 *     prevents two concurrent runs;
 *   - `options.hooks` (beforeCopy/afterCopy/beforeCommit/afterCommit,
 *     beforeLockReclaim) exist ONLY for deterministic failure/concurrency tests.
 */
export function executeVanthorDataMigration(plan, options = {}) {
  if (!isRecord(options)) throw new TypeError('options must be an object');
  const hooks = isRecord(options.hooks) ? options.hooks : {};
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const checkMode = options.checkMode === undefined ? process.platform !== 'win32' : Boolean(options.checkMode);
  const planId = isRecord(plan) && typeof plan.planId === 'string' ? plan.planId : null;
  const base = {
    schema: MIGRATION_EXECUTION_SCHEMA,
    version: VANTHOR_DATA_COMPAT_VERSION,
    planId,
    sourceDir: isRecord(plan) && typeof plan.sourceDir === 'string' ? plan.sourceDir : null,
    targetDir: isRecord(plan) && typeof plan.targetDir === 'string' ? plan.targetDir : null,
  };

  if (!isRecord(plan) || plan.schema !== MIGRATION_PLAN_SCHEMA || plan.version !== VANTHOR_DATA_COMPAT_VERSION) {
    return { ...base, ok: false, status: 'invalid-plan', code: VANTHOR_COMPAT_CODES.INVALID_PLAN, migrated: false };
  }
  if (plan.status === 'no-legacy-source') {
    return { ...base, ok: true, status: 'no-legacy-source', migrated: false, verified: false, counts: { entries: 0, directories: 0, files: 0, bytes: 0, copied: 0, verifiedExisting: 0, excluded: 0 } };
  }
  if (plan.status === 'explicit-data-dir-in-use') {
    return { ...base, ok: true, status: 'explicit-data-dir-in-use', migrated: false, verified: false, dataDir: typeof plan.dataDir === 'string' ? plan.dataDir : null };
  }
  if (plan.status === 'no-safe-entries') {
    return { ...base, ok: true, status: 'no-safe-entries', migrated: false, verified: false, excluded: Array.isArray(plan.excluded) ? plan.excluded : [], counts: { entries: 0, directories: 0, files: 0, bytes: 0, copied: 0, verifiedExisting: 0, excluded: Array.isArray(plan.excluded) ? plan.excluded.length : 0 } };
  }
  if (plan.status !== 'ready' || (Array.isArray(plan.blocked) && plan.blocked.length > 0)) {
    return {
      ...base, ok: false, status: 'blocked', migrated: false,
      code: plan.code || (Array.isArray(plan.blocked) && plan.blocked[0] ? plan.blocked[0].code : null) || VANTHOR_COMPAT_CODES.PLAN_INTEGRITY,
      blocked: Array.isArray(plan.blocked) ? plan.blocked : [],
    };
  }

  const invalid = validatePlanForExecution(plan);
  if (invalid) return { ...base, ok: false, status: 'invalid-plan', code: invalid, migrated: false };

  const sourceDir = resolve(plan.sourceDir);
  const targetDir = resolve(plan.targetDir);
  const work = vanthorCompatWorkPaths(targetDir);
  const workDirCheck = ensureWorkDir(work.workDir);
  if (!workDirCheck.ok) {
    return { ...base, ok: false, status: 'blocked', code: workDirCheck.code, migrated: false };
  }
  const lock = acquireLock(work.lockPath, plan.planId, clock, hooks);
  if (!lock.acquired) {
    return { ...base, ok: false, status: lock.status || 'locked', code: lock.code, migrated: false, lockPath: work.lockPath };
  }
  try {
    return runLocked(plan, { sourceDir, targetDir, work, hooks, clock, checkMode, base });
  } finally {
    releaseLock(work.lockPath);
  }
}

// ---------------------------------------------------------------------------
// 6. Stable-identity compatibility exception map (MUST NOT be renamed)
// ---------------------------------------------------------------------------

/**
 * Every entry is a stable identifier that the Vanthor identity transition
 * deliberately does NOT change. Each carries reason / owner / risk /
 * migrationStrategy / reviewCondition. `identifier` is display text;
 * `identifiers` holds the exact strings an automated check can match.
 *
 * The map is intentionally explicit: a future rename proposal must show
 * which exception it is changing, why, who owns it, the risk, and the review
 * condition. Nothing in this module renames or aliases these values.
 */
const STABLE_IDENTITY_EXCEPTION_LIST = [
  {
    id: 'bundle-id.stable',
    category: 'application-bundle-id',
    identifier: 'com.shall.controlcenter.personal',
    identifiers: ['com.shall.controlcenter.personal'],
    surfaces: ['packaging/macos/Shall Control Center.app/Contents/Info.plist', 'packages/shall-product/src/releaseProvenance.js'],
    reason: 'Installed macOS app identity: LaunchServices, TCC/privacy grants, login items, update detection and release-provenance channel isolation all key on CFBundleIdentifier. A rename creates a second app and orphans grants.',
    owner: 'macOS release/packaging owner',
    risk: 'high',
    migrationStrategy: 'Keep verbatim; no alias or rename. A Vanthor display name may only change CFBundleDisplayName/CFBundleName in a separately reviewed packaging change.',
    reviewCondition: 'Only with an owner-approved, signed migration proving existing TCC grants, login items, update channel and the installed bundle remain reachable for both identifiers; requires packaged round-trip evidence. Not in VANTHOR-DATA-COMPAT.',
  },
  {
    id: 'bundle-id.development',
    category: 'application-bundle-id',
    identifier: 'com.shall.controlcenter.dev',
    identifiers: ['com.shall.controlcenter.dev'],
    surfaces: ['packages/shall-product/src/releaseProvenance.js', 'scripts/v64-package-helpers.mjs'],
    reason: 'Development channel bundle id; channel isolation keeps development data/credentials separate from stable on the same login keychain and LaunchServices database.',
    owner: 'macOS release/packaging owner',
    risk: 'high',
    migrationStrategy: 'Keep verbatim; no alias or rename.',
    reviewCondition: 'Same as bundle-id.stable plus a channel-isolation proof (stable and development never share a placement, port, profile or keychain service).',
  },
  {
    id: 'bundle-id.beta',
    category: 'application-bundle-id',
    identifier: 'com.shall.controlcenter.beta',
    identifiers: ['com.shall.controlcenter.beta'],
    surfaces: ['packages/shall-product/src/releaseProvenance.js'],
    reason: 'Beta channel bundle id declared in the release channel plan; changing it breaks channel isolation and upgrade/identity comparisons.',
    owner: 'macOS release/packaging owner',
    risk: 'high',
    migrationStrategy: 'Keep verbatim; no alias or rename.',
    reviewCondition: 'Same as bundle-id.stable plus channel-isolation proof and an actual beta artifact test before any change.',
  },
  {
    id: 'bundle-id.lanternmeadows',
    category: 'application-bundle-id',
    identifier: 'com.shall.controlcenter.lanternmeadows',
    identifiers: ['com.shall.controlcenter.lanternmeadows'],
    surfaces: ['scripts/build-lantern-ios.mjs'],
    reason: 'Simulator wrapper bundle id for the LanternMeadows game reference; a brand rename is not a reason to break its install/launch identity.',
    owner: 'game-reference / iOS wrapper owner',
    risk: 'low',
    migrationStrategy: 'Keep verbatim; rename only alongside a review of the simulator wrapper build script.',
    reviewCondition: 'Only if the game reference wrapper is deliberately retired or rebuilt; owner review of build-lantern-ios.mjs evidence.',
  },
  {
    id: 'signing.macos',
    category: 'signing-identity',
    identifier: 'ad-hoc codesign (--sign -, no Developer ID, no notarization, no Team ID)',
    identifiers: ['ad-hoc', 'codesign --sign -', 'Developer ID: none', 'TeamIdentifier: none'],
    surfaces: ['scripts/v64-package-helpers.mjs', 'scripts/shall-app-bundle-update.mjs', 'packaging/macos/README.md'],
    reason: 'The current macOS package is ad-hoc signed with no Developer ID identity or notarization. Changing signer/team is a release-engineering decision that changes Gatekeeper, update trust and keychain ACL expectations; it must not ride on the brand rename.',
    owner: 'macOS release/packaging owner',
    risk: 'high',
    migrationStrategy: 'Keep existing ad-hoc signing mode and identity; no signing, bundle, entitlement or notarization change in this workstream.',
    reviewCondition: 'Explicit owner release-signing decision with a signing identity plan, notarization/update verification and packaged-app smoke before any change.',
  },
  {
    id: 'keychain.service-prefix',
    category: 'keychain',
    identifier: 'com.shall.controlcenter.credentials',
    identifiers: ['com.shall.controlcenter.credentials'],
    surfaces: ['scripts/macos-keychain-vault.mjs (KEYCHAIN_SERVICE_PREFIX)'],
    reason: 'Keychain generic-password items are addressed by (service, account); the service starts with this prefix. Renaming it makes every stored plugin credential unreachable and could orphan items.',
    owner: 'credential-vault owner (V6.5 §6.4)',
    risk: 'high',
    migrationStrategy: 'Keep verbatim. Do not re-key, copy, alias or delete existing Keychain items; no Keychain access in this workstream.',
    reviewCondition: 'Only a separately owner-approved credential migration that reads old items in place, writes new ones with explicit consent and has rollback/verification; never as part of a display-brand change.',
  },
  {
    id: 'keychain.channel-profiles',
    category: 'keychain',
    identifier: 'shall-control-center / shall-control-center-dev channel ids',
    identifiers: ['shall-control-center', 'shall-control-center-dev'],
    surfaces: ['apps/local-runtime/src/app.js (KEYCHAIN_CHANNEL_PROFILES, resolveKeychainChannel)', 'scripts/macos-keychain-vault.mjs (buildServiceName channel component)'],
    reason: 'The stable/development channel component is embedded in the Keychain item service name and keeps two app bundles from reading each other\'s credentials. Env names SHALL_KEYCHAIN_CHANNEL / SHALL_PROFILE_NAME / SHALL_CHANNEL select it and are legacy-only (never VANTHOR_-aliased).',
    owner: 'credential-vault owner (V6.5 §6.4)',
    risk: 'high',
    migrationStrategy: 'Keep profile/channel values and env names verbatim; do not add VANTHOR_KEYCHAIN_CHANNEL aliases.',
    reviewCondition: 'Only after a channel-isolation + credential migration review proving both bundles still address exactly their own items.',
  },
  {
    id: 'keychain.account-namespace',
    category: 'keychain',
    identifier: 'shall.plugins.connections (vault account namespace, ${namespace}.v1.${connectionId})',
    identifiers: ['shall.plugins.connections', 'shall.plugins.connections.v1.'],
    surfaces: ['packages/shall-plugins/src/secure-store-contract.js (SECURE_STORE_NAMESPACE, credentialStoreKey)', 'scripts/macos-keychain-vault.mjs (account = vault key)'],
    reason: 'Existing vault accounts are addressed by this namespace plus the connection id; changing the namespace makes every stored credential miss and can strand Keychain items.',
    owner: 'credential-vault owner (V6.5 §6.4)',
    risk: 'high',
    migrationStrategy: 'Keep verbatim; no namespace rename, no alias lookup and no copy of secret material.',
    reviewCondition: 'Only a credential-vault migration with dual-read compatibility, explicit owner authorization, rollback and Keychain isolation evidence.',
  },
  {
    id: 'keychain.access-group',
    category: 'keychain',
    identifier: 'unset — no keychain-access-groups / kSecAttrAccessGroup entitlement is declared',
    identifiers: ['kSecAttrAccessGroup: unset', 'keychain-access-groups: unset'],
    surfaces: ['scripts/macos-keychain-vault.mjs (SecItem queries set service/account only)', 'packaging/macos (no entitlements declaring keychain-access-groups)'],
    reason: 'No shared access group is declared today; the default per-binary keychain ACL is what permits the vault helper to read its items. Adding/changing a group would change who can read existing credentials and requires entitlements + signing review.',
    owner: 'macOS release/packaging owner + credential-vault owner',
    risk: 'high',
    migrationStrategy: 'Keep absent; do not add or change access groups, entitlements or signing identifiers in this workstream.',
    reviewCondition: 'Only with an entitlement/signing review, explicit owner approval and evidence that existing items remain readable by the same helper after the change.',
  },
  {
    id: 'oauth.google.credentials-env',
    category: 'oauth',
    identifier: 'SHALL_GOOGLE_CLIENT_ID / SHALL_GOOGLE_CLIENT_SECRET / SHALL_GOOGLE_REDIRECT_URI',
    identifiers: ['SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI'],
    surfaces: ['apps/local-runtime/src/app.js (auth env reads)', 'packages/shall-product/src/authIdentity.js'],
    reason: 'Google OAuth is bound to the registered client id and authorized redirect URIs, and the env names are read directly by the runtime. Renaming env names or values invalidates consent and callback verification. These are also secret-bearing: legacy-only, never aliased or printed.',
    owner: 'auth/identity owner',
    risk: 'high',
    migrationStrategy: 'Keep env names and values verbatim; VANTHOR_* aliases are refused for these suffixes by classifyEnvSuffix/resolveEnvCompat.',
    reviewCondition: 'Only with a new owner-managed Google Cloud OAuth client, re-consent plan, callback verification and secret handling review.',
  },
  {
    id: 'oauth.google.callback-routes',
    category: 'oauth',
    identifier: '/api/v1/auth/google/start and /api/v1/auth/google/callback',
    identifiers: ['/api/v1/auth/google/start', '/api/v1/auth/google/callback'],
    surfaces: ['apps/local-runtime/src/app.js (Google OAuth routes)'],
    reason: 'The redirect URI pathname is registered in the Google OAuth client and checked during the code exchange; moving the route breaks login and could break the redirect_uri check.',
    owner: 'auth/identity owner',
    risk: 'high',
    migrationStrategy: 'Keep routes and the redirect URI verbatim; do not add a Vanthor-branded callback path in this workstream.',
    reviewCondition: 'Only after registering and verifying the new redirect URI with the OAuth provider and keeping the old callback working through a transition; owner sign-off.',
  },
  {
    id: 'oauth.plugin.callback-route',
    category: 'oauth',
    identifier: '/api/v1/plugins/connections/:provider/callback',
    identifiers: ['/api/v1/plugins/connections/:provider/callback'],
    surfaces: ['apps/local-runtime/src/app.js (plugin connection gateway/callback)', 'apps/local-runtime/test/v7-plugin-connections*'],
    reason: 'Installed plugin flows carry public clientId + redirectUri descriptors whose pathname must equal this route. Renaming the path invalidates configured provider flows and state-binding checks.',
    owner: 'plugin-connection owner (V6.5 §6)',
    risk: 'high',
    migrationStrategy: 'Keep route and provider flow clientId/redirectUri descriptors verbatim; no new brand-specific callback path.',
    reviewCondition: 'Only after re-verifying every installed provider flow descriptor and adding a dual-callback compatibility window approved by the owner.',
  },
  {
    id: 'device.pairing.state',
    category: 'device-pairing',
    identifier: 'workforce_settings key v7.remoteMobile.state.v1 + schema shall.v7RemoteMobile.state.v1',
    identifiers: ['v7.remoteMobile.state.v1', 'shall.v7RemoteMobile.state.v1'],
    surfaces: ['apps/local-runtime/src/remoteMobile.js (V7_REMOTE_MOBILE_STATE_KEY, V7_REMOTE_MOBILE_STATE_SCHEMA)'],
    reason: 'Paired-device claim sessions, device ids and credential metadata are persisted under this KV key with a strict schema string; renaming either hides existing pairings or fails validation.',
    owner: 'device-pairing owner',
    risk: 'high',
    migrationStrategy: 'Keep key and schema verbatim; no in-place rename or copy of pairing state in this workstream.',
    reviewCondition: 'Only with a paired-device state migration that keeps old rows readable, preserves/revokes pairings correctly and is owner-approved.',
  },
  {
    id: 'device.pairing.claim-domain',
    category: 'device-pairing',
    identifier: 'shall-mobile-claim-session:v1: (claim-session token hash domain)',
    identifiers: ['shall-mobile-claim-session:v1:'],
    surfaces: ['apps/local-runtime/src/remoteMobile.js (tokenHash)'],
    reason: 'Claim-session token hashes are computed with this domain prefix; changing it breaks verification of in-flight claim sessions and can strand one-time credential pickup.',
    owner: 'device-pairing owner',
    risk: 'high',
    migrationStrategy: 'Keep domain string verbatim; never rehash or copy claim-session secrets.',
    reviewCondition: 'Only with an explicit claim-session migration/expiry plan and owner approval.',
  },
  {
    id: 'device.pairing.identity-strings',
    category: 'device-pairing',
    identifier: 'mobile-pairing / mobile-pairing-challenge context identifiers and d_ device-id prefix',
    identifiers: ['mobile-pairing', 'mobile-pairing-challenge', 'd_'],
    surfaces: ['apps/local-runtime/src/remoteMobile.js (identity context)', 'packages/shall-device/src/index.js (deviceId prefix)'],
    reason: 'Pairing context/bridge identity strings and the device-id prefix are persisted/validated identifiers for existing pairings and device rows; renaming breaks claims, authorisation and audit correlation.',
    owner: 'device-pairing owner',
    risk: 'high',
    migrationStrategy: 'Keep verbatim; do not rename pairing tables (pairing_tokens/device_policies) or re-issue existing device ids.',
    reviewCondition: 'Only with a paired-device data migration + revocation plan, owner sign-off and evidence existing devices still authorise or are deliberately re-paired.',
  },
  {
    id: 'database.filename',
    category: 'database',
    identifier: 'shall-control-center.db (+ -wal / -shm sidecars)',
    identifiers: ['shall-control-center.db', 'shall-control-center.db-wal', 'shall-control-center.db-shm'],
    surfaces: ['apps/local-runtime/src/app.js', 'packages/shall-store/src/migrate.js (DEFAULT_DB_PATH)', 'apps/local-runtime/src/isolatedRestoreService.js', 'packages/shall-product/src/runtimeDiagnostics.js', 'packages/shall-backup/src/index.js'],
    reason: 'Existing databases on disk, backup/restore code and diagnostics all refer to this filename. It is a data identifier, not a brand string; a rename would look like data loss and break restore.',
    owner: 'storage owner',
    risk: 'high',
    migrationStrategy: 'Keep filename unchanged. The data-dir migration copies the DB (and sidecars) byte-for-byte under the same name into the canonical vanthor/data directory.',
    reviewCondition: 'Only with a dedicated DB relocation/renaming migration that proves existing DB/WAL/SHM and backup/restore compatibility; never in a brand rename.',
  },
  {
    id: 'database.schema-migrations',
    category: 'database',
    identifier: 'schema_migrations table + numbered migration filenames (0001_init.sql … 0070_*)',
    identifiers: ['schema_migrations', '0001_init.sql'],
    surfaces: ['packages/shall-store/src/migrate.js', 'packages/shall-store/migrations/'],
    reason: 'Applied migration versions are stored as strings from the filenames; renaming files or the bookkeeping table re-runs migrations or corrupts schema verification/restore manifests.',
    owner: 'storage owner',
    risk: 'high',
    migrationStrategy: 'Keep table name and migration filenames verbatim; add new numbered migrations only when a data change is explicitly required (not needed for this rename).',
    reviewCondition: 'Only an owner-approved schema migration with upgrade/downgrade and restore verification; not a compatibility-helper concern.',
  },
  {
    id: 'database.table-names',
    category: 'database',
    identifier: 'existing table names (audit_events, workforce_settings, pairing_tokens, device_policies, shall_accounts, shall_account_security_audit, prompt_runs, …)',
    identifiers: ['audit_events', 'workforce_settings', 'pairing_tokens', 'device_policies', 'shall_account_security_audit', 'prompt_runs'],
    surfaces: ['packages/shall-store/migrations/', 'apps/local-runtime/src/* repositories', 'packages/shall-product/src/accountSecurity.js'],
    reason: 'Existing SQL, backup/restore allowlists, integrity checks and account-security ledgers reference these table names; renaming tables is a destructive DB migration unrelated to the display name.',
    owner: 'storage owner',
    risk: 'high',
    migrationStrategy: 'Keep all existing table names verbatim (including those with the shall_ prefix). No migration in this workstream alters schema/table names.',
    reviewCondition: 'Only a dedicated, owner-approved schema migration with full backup/restore and integrity-chain evidence.',
  },
  {
    id: 'security-audit.actions',
    category: 'security-audit',
    identifier: 'audit_events.action values v7.boundary.sink, approval.context, scheduler.tick_failed, goal.*, schedule.*',
    identifiers: ['v7.boundary.sink', 'approval.context', 'scheduler.tick_failed', 'goal.', 'schedule.'],
    surfaces: ['apps/local-runtime/src/boundarySinks.js (BOUNDARY_SINK_AUDIT_ACTION)', 'apps/local-runtime/src/v7Runtime.js', 'apps/local-runtime/src/stopControlRuntime.js', 'apps/local-runtime/src/missionControlRepository.js'],
    reason: 'Audit chain, restore manifests and security queries match these action identifiers exactly; renaming them hides historical security events and breaks audit-chain verification/reporting.',
    owner: 'security audit owner',
    risk: 'high',
    migrationStrategy: 'Keep action identifiers verbatim; no rewrite of historical audit rows.',
    reviewCondition: 'Only a reviewed audit schema/version migration that preserves old action values and chain verification for both old and new rows.',
  },
  {
    id: 'security-audit.restore-receipts',
    category: 'security-audit',
    identifier: 'restore-audit/ recovery report + receipts.jsonl (kinds backup-verified, isolated-restore)',
    identifiers: ['restore-audit', 'recovery-report.json', 'receipts.jsonl', 'backup-verified', 'isolated-restore'],
    surfaces: ['apps/local-runtime/src/isolatedRestoreService.js (ISOLATED_RESTORE_AUDIT_DIRECTORY, writeReceiptChain)', 'apps/local-runtime/src/restoreEvidenceAdapter.js'],
    reason: 'Restore evidence validation reads these directory/file names and receipt kinds from the chain; renaming breaks verification of existing recovery evidence.',
    owner: 'security audit owner / restore owner',
    risk: 'high',
    migrationStrategy: 'Keep names and receipt kinds verbatim; do not rewrite existing receipt chains.',
    reviewCondition: 'Only with a versioned audit-chain migration that re-verifies old evidence and has owner sign-off.',
  },
  {
    id: 'persisted-state.workforce-settings-keys',
    category: 'persisted-state',
    identifier: 'workforce_settings v7.* keys and stored schema strings (e.g. v7.context.state.v1, shall.v7RemoteMobile.state.v1)',
    identifiers: ['v7.context.state.v1', 'v7.backup.state.v1', 'v7.remoteMobile.state.v1', 'v7.stopControl.state.v1', 'v7.lifecycle.integration.state'],
    surfaces: ['apps/local-runtime/src/v7ContextBackup.js', 'apps/local-runtime/src/stopControlRuntime.js', 'apps/local-runtime/src/remoteMobile.js', 'apps/local-runtime/src/lifecycleIntegration.js', 'apps/local-runtime/src/v7RoutingTeamRuntime.js'],
    reason: 'Persisted JSON state is keyed by v7.* rows and validates embedded `schema` strings starting with shall.; they are data identifiers. Only client presentation preference keys move to the vanthor.* namespace (with legacy shall.* read fallback).',
    owner: 'storage owner / workstream integrator',
    risk: 'high',
    migrationStrategy: 'Keep persisted KV keys and schema strings verbatim. Do not bulk-rewrite DB content. Client preference config uses canonical vanthor.* with read-only shall.* fallback via readConfigCompat.',
    reviewCondition: 'Only a separately approved data migration that dual-reads old rows and proves no state is lost; brand rename alone is not sufficient.',
  },
  {
    id: 'persisted-config.launcher-profile',
    category: 'persisted-state',
    identifier: 'launcher runtime-config keys SHALL_ROOT / SHALL_NODE_BIN / SHALL_PORT / SHALL_STATE_DIR',
    identifiers: ['SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT', 'SHALL_STATE_DIR'],
    surfaces: ['scripts/v64-package-helpers.mjs (generated runtime-config)', 'scripts/shall.mjs (PROFILE_KEYS)', 'packaging/windows/launcher-host.mjs'],
    reason: 'Already-installed launch profiles and CLI profile configs contain these literal keys; renaming them breaks launching/updating the installed app even though a new env alias exists.',
    owner: 'release/packaging owner',
    risk: 'medium',
    migrationStrategy: 'Keep legacy profile keys accepted. New VANTHOR_* env aliases are resolved by resolveEnvCompat for operational suffixes; profile files are not rewritten in place by this workstream.',
    reviewCondition: 'Only with a launcher migration that reads both profile formats and is verified against an installed bundle update round-trip.',
  },
];

export const STABLE_IDENTITY_EXCEPTIONS = deepFreeze(STABLE_IDENTITY_EXCEPTION_LIST);
export const STABLE_IDENTITY_EXCEPTION_MAP = Object.freeze(Object.fromEntries(STABLE_IDENTITY_EXCEPTIONS.map((entry) => [entry.id, entry])));
export const STABLE_IDENTITY_CATEGORIES = Object.freeze([...new Set(STABLE_IDENTITY_EXCEPTIONS.map((entry) => entry.category))]);

/** Find the exception entry claiming an id or one of its exact identifiers. */
export function findStableIdentityException(idOrIdentifier) {
  if (typeof idOrIdentifier !== 'string') return null;
  return STABLE_IDENTITY_EXCEPTIONS.find((entry) => entry.id === idOrIdentifier || entry.identifiers.includes(idOrIdentifier)) || null;
}

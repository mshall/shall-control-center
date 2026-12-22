/**
 * V10 R01 / FR-04 — pure deterministic source-to-build / release manifest
 * assembler, validator and candidate-build diff.
 *
 * This module is a data-in / data-out core:
 *   - it never reads files, hashes real build outputs, runs a build, invokes
 *     codesign / notarytool / Gatekeeper, opens a network socket, spawns a
 *     process, reads the wall clock or uses randomness;
 *   - the only import is `node:crypto` for SHA-256 digests;
 *   - every timestamp comes from an injected clock or from caller-supplied
 *     evidence (never from ambient time);
 *   - every fact is a caller attestation: missing facts stay null and are
 *     reported as blockers, they are never filled with a plausible default;
 *   - inputs are never mutated and every returned manifest, validation report
 *     and diff is deep-frozen;
 *   - the manifest digest is SHA-256 over canonical JSON (object keys sorted),
 *     so the same facts and injected clock produce a byte-identical manifest;
 *   - build-environment strings are redacted (secret keys, token-looking
 *     values, credential URLs, home directories and private temp paths)
 *     before they enter the manifest and therefore before they are hashed.
 *
 * It is deliberately NOT runtime wiring: there is no route, UI, scheduler,
 * persistence, packaging script or release approval here. A manifest that
 * validates as `ready` only means this pure checker found no blocker in the
 * supplied facts. It is not a release GO (R07/R08), not independent review and
 * not a live packaged-candidate smoke.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 R01 / R06 / R08
 *   scripts/v64-package-helpers.mjs (macOS package-manifest.json shape)
 *   scripts/build-windows-portable.mjs (Windows package-manifest.json shape)
 *   packages/shall-product/src/releaseProvenance.js (signing / channel plan)
 *
 * Usage sketch:
 *   const manifest = assembleSourceToBuildManifest(candidate, { now: T0 });
 *   const report = validateSourceToBuildManifest(manifest, {
 *     attestations: { source, artifacts, dependencies, schema, flags },
 *   });
 *   const delta = diffSourceToBuildManifests(before, after);
 */

import { createHash } from 'node:crypto';

export const SOURCE_TO_BUILD_MANIFEST_SCHEMA = 'shall.sourceToBuildManifest.v1';
export const SOURCE_TO_BUILD_MANIFEST_VERSION = 1;
export const SOURCE_TO_BUILD_VALIDATION_SCHEMA = 'shall.sourceToBuildManifest.validation.v1';
export const SOURCE_TO_BUILD_DIFF_SCHEMA = 'shall.sourceToBuildManifest.diff.v1';

export const SOURCE_TO_BUILD_CHANNELS = Object.freeze(['stable', 'development']);

/**
 * Channel isolation data, copied from the existing V6.4 packaging plan
 * (scripts/v64-package-helpers.mjs CHANNELS / releaseProvenance channel plan).
 * Stable and Development must never share a bundle id, profile or port.
 */
export const SOURCE_TO_BUILD_CHANNEL_PLAN = Object.freeze({
  stable: Object.freeze({
    channel: 'stable',
    appName: 'Shall Control Center',
    bundleId: 'com.shall.controlcenter.personal',
    profileName: 'shall-control-center',
    port: 3995,
  }),
  development: Object.freeze({
    channel: 'development',
    appName: 'Shall Control Center Dev',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
  }),
});

export const SOURCE_TO_BUILD_SIGNING_MODES = Object.freeze([
  'developer-id', 'ad-hoc', 'unsigned', 'unknown',
]);

export const SOURCE_TO_BUILD_ARTIFACT_FORMATS = Object.freeze(['dmg', 'zip']);

export const SOURCE_TO_BUILD_PLATFORM_SUPPORT = Object.freeze(['supported', 'unavailable']);

/**
 * R01 asks for passed / failed / blocked / skipped / simulated / unverified to
 * stay separate; `pending` is also explicit here for an unattempted gate.
 * Only `passed` is a pass. A mandatory skip/simulation/unverified gate is
 * never silently converted into a pass.
 */
export const SOURCE_TO_BUILD_RELEASE_GATE_STATUSES = Object.freeze([
  'passed', 'failed', 'blocked', 'skipped', 'pending', 'simulated', 'unverified',
]);

export const SOURCE_TO_BUILD_MANIFEST_LIMITS = Object.freeze([
  'Pure assembler/validator core: it does not read files, hash build outputs, run a build, invoke codesign/notarytool/Gatekeeper, package, install, notarize or release.',
  'Every hash, commit, dependency, migration, flag, signing and gate fact is trusted as supplied; contradictions are detected only when supplied records disagree or an explicit attestation is passed.',
  'A `ready` gate status means this pure checker found no blocker in the supplied facts. It is not a release GO, not independent review (R07) and not the final owner report (R08).',
  'Redaction is pattern-based best effort for build-environment strings (secret-looking keys/values, credential URLs, home/temp paths); it is not a content-classification system and cannot prove a caller-supplied string is harmless.',
  'Source-file hashing, artifact measurement, signature/notarization verification, installed-candidate inspection and real elapsed measurement (R06) must be produced by real tooling outside this module and supplied as evidence or attestations.',
  'Signing models macOS Developer ID / ad-hoc / unsigned / unknown states; Windows Authenticode is not evaluated, and a Developer ID claim is only a caller attestation, never verified here.',
  'An unavailable platform stays pending: it is never inferred tested, never given a fabricated artifact and never silently dropped from the manifest.',
]);

export const SOURCE_TO_BUILD_CAPABILITIES = Object.freeze({
  readsFilesystem: false,
  hashesFilesAtRuntime: false,
  network: false,
  invokesCodesign: false,
  invokesNotarytool: false,
  invokesGatekeeper: false,
  readsWallClock: false,
  usesRandomness: false,
  packagesBuilds: false,
  runtimeWired: false,
  callerSuppliedFactsOnly: true,
  redactsBuildEnvironment: true,
  validatesAttestations: true,
});

export class SourceToBuildManifestError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'SourceToBuildManifestError';
    this.code = code;
    this.details = details === null ? null : deepFreeze(cloneJson(details, 'details'));
  }
}

/* ------------------------------------------------------------------------- */
/* Deterministic JSON, hashing, time and small type helpers                   */
/* ------------------------------------------------------------------------- */

function fail(code, message, details = null) {
  throw new SourceToBuildManifestError(code, message, details);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareStrings(a, b) {
  return a < b ? -1 : (a > b ? 1 : 0);
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return value;
}

function cloneJson(value, label = 'value', seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('source-to-build-manifest/invalid-json', `${label} contains a non-finite number.`);
    return value;
  }
  if (typeof value !== 'object') {
    fail('source-to-build-manifest/invalid-json', `${label} contains a value of type ${typeof value} that cannot be represented in JSON.`);
  }
  if (seen.has(value)) fail('source-to-build-manifest/invalid-json', `${label} is circular.`);
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((item, index) => cloneJson(item, `${label}[${index}]`, seen));
  } else if (isPlainObject(value)) {
    out = {};
    for (const key of Object.keys(value)) {
      Object.defineProperty(out, key, {
        value: cloneJson(value[key], `${label}.${key}`, seen),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  } else {
    fail('source-to-build-manifest/invalid-json', `${label} is not a plain object or array.`);
  }
  seen.delete(value);
  return out;
}

/**
 * Deterministic canonical JSON: object keys sorted by UTF-16 code unit, array
 * order preserved, only JSON-representable data accepted.
 */
export function canonicalJson(value, seen = new WeakSet()) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('source-to-build-manifest/invalid-json', 'Canonical JSON does not accept non-finite numbers.');
    return JSON.stringify(value);
  }
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type !== 'object') {
    fail('source-to-build-manifest/invalid-json', `Canonical JSON cannot encode a value of type ${type}.`);
  }
  if (seen.has(value)) {
    fail('source-to-build-manifest/invalid-json', 'Canonical JSON cannot encode a circular structure.');
  }
  seen.add(value);
  let text;
  if (Array.isArray(value)) {
    text = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
  } else {
    if (!isPlainObject(value)) {
      fail('source-to-build-manifest/invalid-json', 'Canonical JSON only accepts plain objects and arrays.');
    }
    const keys = Object.keys(value).sort(compareStrings);
    text = `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`).join(',')}}`;
  }
  seen.delete(value);
  return text;
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

const HEX64 = /^[0-9a-f]{64}$/;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST_FORMAT = /^sha256:[0-9a-f]{64}$/;
const ZONED_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function clockValueToMs(value, label) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('source-to-build-manifest/invalid-time', `${label} must be a finite epoch-millisecond number, Date or zone-qualified ISO-8601 string.`);
    const ms = Math.trunc(value);
    const date = new Date(ms);
    if (!Number.isFinite(date.getTime())) fail('source-to-build-manifest/invalid-time', `${label} is outside the representable Date range.`);
    return ms;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) fail('source-to-build-manifest/invalid-time', `${label} is an invalid Date.`);
    return ms;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!ZONED_ISO.test(text)) {
      fail('source-to-build-manifest/invalid-time', `${label} must be a zone-qualified ISO-8601 timestamp (for example 2026-12-23T10:00:00.000Z).`);
    }
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) fail('source-to-build-manifest/invalid-time', `${label} is not a parseable timestamp: "${text}".`);
    return ms;
  }
  fail('source-to-build-manifest/invalid-time', `${label} must be a finite epoch-millisecond number, Date or zone-qualified ISO-8601 string.`);
}

function isoAt(ms) {
  return new Date(ms).toISOString();
}

function normalizeTimestamp(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!ZONED_ISO.test(text)) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  try {
    return isoAt(ms);
  } catch {
    return null;
  }
}

function textOrNull(value, maxLength = 4096) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  return trimmed;
}

function intOrNull(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function hashOrNull(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim().toLowerCase();
  if (text.startsWith('sha256:')) text = text.slice('sha256:'.length);
  return HEX64.test(text) ? text : null;
}

function objectIdOrNull(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  return OBJECT_ID.test(text) ? text : null;
}

function resolveInjectedNow(options) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) fail('source-to-build-manifest/invalid-options', 'options must be a plain object.');
  if (options.now !== undefined) return clockValueToMs(options.now, 'options.now');
  if (typeof options.clock === 'function') {
    let value;
    try {
      value = options.clock();
    } catch (error) {
      fail('source-to-build-manifest/invalid-clock', `options.clock() threw: ${error && error.message ? error.message : String(error)}`);
    }
    return clockValueToMs(value, 'options.clock()');
  }
  fail(
    'source-to-build-manifest/clock-required',
    'An injected clock is required: pass options.now or options.clock. This module never reads the wall clock.',
  );
}

/* ------------------------------------------------------------------------- */
/* Redaction of build environment / free-text strings                         */
/* ------------------------------------------------------------------------- */

const SECRET_KEY_RE = /(?:secret|token|password|passwd|passphrase|api[_-]?key|authorization|cookie|credential|private[_-]?key|access[_-]?key|session[_-]?id)/i;

const SECRET_VALUE_RULES = Object.freeze([
  ['private_key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g],
  ['bearer_token', /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi],
  ['github_token', /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['aws_access_key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['api_key', /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g],
]);

const CREDENTIAL_URL_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;
const HOME_PATH_RULES = Object.freeze([
  /(^|[^A-Za-z0-9_.-])(?:\/Users\/[^/\s"'`;:,]+|\/home\/[^/\s"'`;:,]+)/g,
  /(^|[^A-Za-z0-9_.-])[A-Za-z]:\\Users\\[^\\\s"'`;:,]+/g,
]);
const TEMP_PATH_RE = /(^|[\s"'=:;(?&])(?:\/(?:private\/)?(?:var\/folders|tmp)\/[^\s"'`;]+)/g;

function redactText(input) {
  let out = input;
  const kinds = new Set();
  for (const [kind, rule] of SECRET_VALUE_RULES) {
    rule.lastIndex = 0;
    if (rule.test(out)) {
      rule.lastIndex = 0;
      out = out.replace(rule, '[REDACTED]');
      kinds.add(kind);
    }
  }
  CREDENTIAL_URL_RE.lastIndex = 0;
  if (CREDENTIAL_URL_RE.test(out)) {
    CREDENTIAL_URL_RE.lastIndex = 0;
    out = out.replace(CREDENTIAL_URL_RE, (match, scheme) => `${scheme}[REDACTED]@`);
    kinds.add('credential_url');
  }
  for (const rule of HOME_PATH_RULES) {
    rule.lastIndex = 0;
    if (rule.test(out)) {
      rule.lastIndex = 0;
      out = out.replace(rule, '$1<HOME>');
      kinds.add('home_path');
    }
  }
  TEMP_PATH_RE.lastIndex = 0;
  if (TEMP_PATH_RE.test(out)) {
    TEMP_PATH_RE.lastIndex = 0;
    out = out.replace(TEMP_PATH_RE, '$1<TMP>');
    kinds.add('temp_path');
  }
  return { text: out, kinds: [...kinds].sort(compareStrings) };
}

function createRedactionContext() {
  return { byPath: new Map() };
}

function recordRedaction(ctx, path, kinds) {
  if (!ctx || kinds.length === 0) return;
  let set = ctx.byPath.get(path);
  if (!set) {
    set = new Set();
    ctx.byPath.set(path, set);
  }
  for (const kind of kinds) set.add(kind);
}

function finalizeRedactions(ctx) {
  return [...ctx.byPath.entries()]
    .map(([path, kinds]) => ({ path, kinds: [...kinds].sort(compareStrings) }))
    .sort((a, b) => compareStrings(a.path, b.path));
}

function redactWithContext(ctx, path, text) {
  const result = redactText(text);
  if (result.kinds.length > 0) recordRedaction(ctx, path, result.kinds);
  return result.text;
}

function sanitizeJson(value, path, ctx, depth = 0) {
  if (depth > 24) fail('source-to-build-manifest/invalid-json', `${path} is nested too deeply.`);
  if (value === null || value === undefined) return null;
  const type = typeof value;
  if (type === 'string') return redactWithContext(ctx, path, value);
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeJson(item, `${path}[${index}]`, ctx, depth + 1));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      const childPath = `${path}.${key}`;
      if (SECRET_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
        recordRedaction(ctx, childPath, ['secret_key']);
        continue;
      }
      out[key] = sanitizeJson(value[key], childPath, ctx, depth + 1);
    }
    return out;
  }
  fail('source-to-build-manifest/invalid-json', `${path} contains a value of type ${type} that cannot be represented in JSON.`);
}

/**
 * Public redaction helper: returns a deep-frozen, redacted copy of a build
 * environment. Secret-looking entries become "[REDACTED]"; credential URLs
 * lose their userinfo; home and temp directories become "<HOME>"/"<TMP>".
 */
export function redactBuildEnvironment(environment) {
  return redactBuildEnvironmentWithReport(environment).environment;
}

/**
 * Public redaction helper with an audit trail. `redactions` contains paths and
 * kinds only — never the removed value.
 */
export function redactBuildEnvironmentWithReport(environment) {
  if (!isPlainObject(environment)) {
    fail('source-to-build-manifest/invalid-environment', 'buildEnvironment must be a plain object.');
  }
  const ctx = createRedactionContext();
  const value = sanitizeJson(environment, 'buildEnvironment', ctx, 0);
  return deepFreeze({ environment: value, redactions: finalizeRedactions(ctx) });
}

/* ------------------------------------------------------------------------- */
/* Candidate normalization                                                    */
/* ------------------------------------------------------------------------- */

function normalizeInstructions(raw, ctx) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    const at = `build.instructions[${i}]`;
    if (typeof entry === 'string') {
      const command = textOrNull(entry, 8000);
      out.push({ command: command === null ? null : redactWithContext(ctx, `${at}.command`, command) });
      continue;
    }
    if (isPlainObject(entry)) {
      const command = textOrNull(entry.command, 8000);
      const step = textOrNull(entry.step, 500);
      const item = {};
      if (step !== null) item.step = redactWithContext(ctx, `${at}.step`, step);
      item.command = command === null ? null : redactWithContext(ctx, `${at}.command`, command);
      out.push(item);
      continue;
    }
    out.push({ command: null });
  }
  return out;
}

function normalizeVersionMap(raw, path, ctx) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const key of Object.keys(raw).sort(compareStrings)) {
    const value = raw[key];
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value).trim();
      out[key] = text.length === 0 ? null : redactWithContext(ctx, `${path}.${key}`, text);
    } else {
      out[key] = null;
    }
  }
  return out;
}

function normalizeDependencies(raw, ctx) {
  const src = isPlainObject(raw) ? raw : {};
  const packagesIn = Array.isArray(src.packages) ? src.packages : [];
  const packages = packagesIn.map((entry, index) => {
    const item = isPlainObject(entry) ? entry : {};
    const name = textOrNull(item.name, 300);
    const version = textOrNull(item.version, 100);
    return {
      name: name === null ? null : redactWithContext(ctx, `dependencies.packages[${index}].name`, name),
      version: version === null ? null : redactWithContext(ctx, `dependencies.packages[${index}].version`, version),
    };
  });
  packages.sort((a, b) => compareStrings(a.name ?? '', b.name ?? '') || compareStrings(a.version ?? '', b.version ?? ''));
  const lockIn = isPlainObject(src.lock) ? src.lock : {};
  const lockPath = textOrNull(lockIn.path, 500);
  return {
    packages,
    lock: {
      path: lockPath === null ? null : redactWithContext(ctx, 'dependencies.lock.path', lockPath),
      sha256: hashOrNull(lockIn.sha256 ?? src.lockSha256),
    },
  };
}

function normalizeSchemaState(raw, ctx) {
  const src = isPlainObject(raw) ? raw : {};
  const migrationsIn = Array.isArray(src.migrations) ? src.migrations : [];
  const migrations = migrationsIn.map((entry, index) => {
    if (typeof entry === 'string') {
      const id = textOrNull(entry, 300);
      return { id: id === null ? null : redactWithContext(ctx, `schemaState.migrations[${index}].id`, id), ordinal: null, sha256: null };
    }
    const item = isPlainObject(entry) ? entry : {};
    const id = textOrNull(item.id ?? item.name ?? item.version, 300);
    return {
      id: id === null ? null : redactWithContext(ctx, `schemaState.migrations[${index}].id`, id),
      ordinal: Number.isInteger(item.ordinal) ? item.ordinal : null,
      sha256: hashOrNull(item.sha256),
    };
  });
  migrations.sort((a, b) => (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER)
    || compareStrings(a.id ?? '', b.id ?? ''));
  const schemaVersion = textOrNull(src.schemaVersion, 200);
  const head = textOrNull(src.head, 300);
  return {
    schemaVersion: schemaVersion === null ? null : redactWithContext(ctx, 'schemaState.schemaVersion', schemaVersion),
    head: head === null ? null : redactWithContext(ctx, 'schemaState.head', head),
    migrations,
  };
}

function normalizePlatforms(raw) {
  if (!Array.isArray(raw)) return [];
  const platforms = raw.map((entry) => {
    const item = isPlainObject(entry) ? entry : {};
    const os = textOrNull(item.os, 100);
    const arch = textOrNull(item.arch, 100);
    const support = textOrNull(item.support, 100);
    return {
      os: os === null ? null : os.toLowerCase(),
      arch: arch === null ? null : arch.toLowerCase(),
      support: support === null ? null : support.toLowerCase(),
    };
  });
  platforms.sort((a, b) => compareStrings(a.os ?? '', b.os ?? '') || compareStrings(a.arch ?? '', b.arch ?? ''));
  return platforms;
}

function normalizeFlags(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const key of Object.keys(raw).sort(compareStrings)) {
    const value = raw[key];
    out[key] = (typeof value === 'boolean' || typeof value === 'string' || value === null
      || (typeof value === 'number' && Number.isFinite(value))) ? value : null;
  }
  return out;
}

function assertSafeSourcePath(path) {
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\') || path.includes('\0')) {
    fail('source-to-build-manifest/unsafe-source-path', 'source.files[].path must be a repo-relative POSIX path (no absolute path, drive, backslash or NUL).');
  }
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    fail('source-to-build-manifest/unsafe-source-path', 'source.files[].path must not contain empty, "." or ".." segments.');
  }
}

function normalizeSource(raw, ctx) {
  const src = isPlainObject(raw) ? raw : (Array.isArray(raw) ? { files: raw } : {});
  const filesIn = Array.isArray(src.files) ? src.files : [];
  const files = filesIn.map((entry, index) => {
    const item = isPlainObject(entry) ? entry : {};
    let path = textOrNull(item.path, 1000);
    if (path !== null) {
      assertSafeSourcePath(path);
      path = redactWithContext(ctx, `source.files[${index}].path`, path);
    }
    return {
      path,
      size: intOrNull(item.size),
      sha256: hashOrNull(item.sha256),
    };
  });
  files.sort((a, b) => compareStrings(a.path ?? '', b.path ?? ''));
  let totalBytes = 0;
  for (const file of files) {
    if (Number.isInteger(file.size)) totalBytes += file.size;
  }
  return { fileCount: files.length, totalBytes, files };
}

function assertSafeArtifactName(name) {
  if (name.includes('/') || name.includes('\\') || name.includes('\0') || name === '.' || name === '..') {
    fail('source-to-build-manifest/unsafe-artifact-name', 'artifacts[].name must be a bare file name (no directory, backslash or NUL).');
  }
}

function normalizeArtifacts(raw, ctx) {
  if (!Array.isArray(raw)) return [];
  const artifacts = raw.map((entry, index) => {
    const item = isPlainObject(entry) ? entry : {};
    const platform = isPlainObject(item.platform) ? item.platform : {};
    let name = textOrNull(item.name ?? item.file ?? item.fileName, 500);
    if (name !== null) {
      assertSafeArtifactName(name);
      name = redactWithContext(ctx, `artifacts[${index}].name`, name);
    }
    const format = textOrNull(item.format, 50);
    const os = textOrNull(item.os ?? platform.os, 100);
    const arch = textOrNull(item.arch ?? platform.arch, 100);
    const channel = textOrNull(item.channel, 100);
    return {
      name,
      format: format === null ? null : format.toLowerCase(),
      os: os === null ? null : os.toLowerCase(),
      arch: arch === null ? null : arch.toLowerCase(),
      size: intOrNull(item.size),
      sha256: hashOrNull(item.sha256),
      channel: channel === null ? null : channel.toLowerCase(),
    };
  });
  artifacts.sort((a, b) => compareStrings(a.name ?? '', b.name ?? ''));
  return artifacts;
}

function normalizeSigning(raw) {
  if (typeof raw === 'string') {
    return { mode: raw.trim().toLowerCase() || null, developerId: null, notarized: null, verified: null };
  }
  if (!isPlainObject(raw)) return null;
  const modeRaw = raw.mode ?? raw.kind ?? raw.state;
  const mode = typeof modeRaw === 'string' && modeRaw.trim() !== '' ? modeRaw.trim().toLowerCase() : null;
  return {
    mode,
    developerId: typeof raw.developerId === 'boolean' ? raw.developerId : null,
    notarized: typeof raw.notarized === 'boolean' ? raw.notarized : null,
    verified: typeof raw.verified === 'boolean' ? raw.verified : null,
  };
}

function normalizeChannelPlacement(raw) {
  if (!isPlainObject(raw)) return null;
  const channel = textOrNull(raw.channel, 100);
  return {
    channel: channel === null ? null : channel.toLowerCase(),
    bundleId: textOrNull(raw.bundleId, 300),
    profileName: textOrNull(raw.profileName, 300),
    port: Number.isInteger(raw.port) ? raw.port : null,
  };
}

function normalizeGates(raw, ctx) {
  if (!Array.isArray(raw)) return [];
  const gates = raw.map((entry, index) => {
    const item = isPlainObject(entry) ? entry : {};
    const id = textOrNull(item.id ?? item.gate ?? item.name, 200);
    const status = textOrNull(item.status, 100);
    const evidence = textOrNull(item.evidence, 1000);
    const gate = {
      id: id === null ? null : redactWithContext(ctx, `releaseGates[${index}].id`, id),
      status: status === null ? null : status.toLowerCase(),
      required: item.required !== false,
      evidence: evidence === null ? null : redactWithContext(ctx, `releaseGates[${index}].evidence`, evidence),
    };
    return gate;
  });
  gates.sort((a, b) => compareStrings(a.id ?? '', b.id ?? ''));
  return gates;
}

function normalizeCandidate(raw) {
  if (!isPlainObject(raw)) fail('source-to-build-manifest/invalid-candidate', 'candidate must be a plain object.');
  const ctx = createRedactionContext();

  const nested = isPlainObject(raw.candidate) ? raw.candidate : {};
  const candidate = {
    id: textOrNull(nested.id, 200) ?? textOrNull(raw.candidateId, 200),
    version: textOrNull(nested.version, 100) ?? textOrNull(raw.version, 100),
    build: textOrNull(nested.build, 100) ?? textOrNull(raw.build, 100),
  };

  const repoIn = isPlainObject(raw.repo) ? raw.repo : {};
  const channel = textOrNull(repoIn.channel ?? raw.channel, 100);
  const repo = {
    commit: objectIdOrNull(repoIn.commit ?? raw.commit),
    tree: objectIdOrNull(repoIn.tree),
    branch: textOrNull(repoIn.branch, 300),
    channel: channel === null ? null : channel.toLowerCase(),
  };

  const buildInstructions = normalizeInstructions(raw.buildInstructions, ctx);
  const builtAt = normalizeTimestamp(raw.builtAt ?? raw.buildTimestamp);

  const runtimeRaw = normalizeVersionMap(raw.runtime, 'runtime', ctx);
  const toolchain = normalizeVersionMap(raw.toolchain, 'toolchain', ctx);

  const hardware = isPlainObject(raw.hardware) ? sanitizeJson(raw.hardware, 'hardware', ctx, 0) : null;
  const testProfile = isPlainObject(raw.testProfile) ? sanitizeJson(raw.testProfile, 'testProfile', ctx, 0) : null;
  const buildEnvironment = isPlainObject(raw.buildEnvironment)
    ? sanitizeJson(raw.buildEnvironment, 'buildEnvironment', ctx, 0)
    : (isPlainObject(raw.environment) ? sanitizeJson(raw.environment, 'buildEnvironment', ctx, 0) : {});

  const content = {
    schema: SOURCE_TO_BUILD_MANIFEST_SCHEMA,
    version: SOURCE_TO_BUILD_MANIFEST_VERSION,
    candidate,
    repo,
    channelPlacement: normalizeChannelPlacement(raw.channelPlacement),
    build: { instructions: buildInstructions, builtAt },
    runtime: runtimeRaw,
    toolchain,
    dependencies: normalizeDependencies(raw.dependencies, ctx),
    schemaState: normalizeSchemaState(raw.schemaState ?? raw.schema, ctx),
    platforms: normalizePlatforms(raw.platforms),
    hardware,
    testProfile,
    effectiveFlags: normalizeFlags(raw.effectiveFlags),
    source: normalizeSource(raw.source, ctx),
    artifacts: normalizeArtifacts(raw.artifacts, ctx),
    signing: normalizeSigning(raw.signing),
    buildEnvironment,
    redactions: [],
    releaseGates: normalizeGates(raw.releaseGates, ctx),
  };
  content.redactions = finalizeRedactions(ctx);
  return content;
}

/* ------------------------------------------------------------------------- */
/* Findings, base content checks and release-gate summary                     */
/* ------------------------------------------------------------------------- */

const SEVERITY_RANK = Object.freeze({ error: 0, pending: 1, info: 2 });

function sortFindings(findings) {
  return [...findings].sort((a, b) => (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    || compareStrings(a.code, b.code)
    || compareStrings(a.section, b.section)
    || compareStrings(a.ref ?? '', b.ref ?? '')
    || compareStrings(a.message, b.message));
}

function buildGate(findings) {
  const blocks = sortFindings(findings.filter((finding) => finding.severity !== 'info'))
    .map((finding) => ({
      code: finding.code,
      severity: finding.severity,
      section: finding.section,
      ref: finding.ref ?? null,
      message: finding.message,
    }));
  let status = 'ready';
  if (blocks.some((block) => block.severity === 'error')) status = 'blocked';
  else if (blocks.some((block) => block.severity === 'pending')) status = 'pending';
  return { status, blocks };
}

function isSortedBy(values, keyOf) {
  for (let i = 1; i < values.length; i += 1) {
    if (compareStrings(keyOf(values[i - 1]) ?? '', keyOf(values[i]) ?? '') > 0) return false;
  }
  return true;
}

function platformKey(os, arch) {
  return `${os ?? ''}\u0000${arch ?? ''}`;
}

function scanForLeaks(value, path, out) {
  if (typeof value === 'string') {
    const kinds = redactText(value).kinds;
    if (kinds.length > 0) out.push({ path, kinds });
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForLeaks(item, `${path}[${index}]`, out));
    return;
  }
  for (const key of Object.keys(value)) scanForLeaks(value[key], path ? `${path}.${key}` : key, out);
}

function computeContentFindings(content) {
  const findings = [];
  const add = (severity, code, section, message, ref = null) => {
    findings.push({ severity, code, section, ref: ref === null ? null : String(ref), message });
  };
  const record = (severity, code, section, message, ref = null) => add(severity, code, section, message, ref);

  const candidate = isPlainObject(content.candidate) ? content.candidate : {};
  if (!candidate.id) record('error', 'candidate_id_missing', 'candidate', 'candidate.id is missing or empty.');
  if (!candidate.version) record('error', 'candidate_version_missing', 'candidate', 'candidate.version is missing or empty.');
  if (!candidate.build) record('error', 'candidate_build_missing', 'candidate', 'candidate.build is missing or empty.');

  const repo = isPlainObject(content.repo) ? content.repo : {};
  if (!repo.commit) record('error', 'repo_commit_missing', 'repo', 'repo.commit is missing or is not a full 40/64-hex git object id.');
  if (!repo.tree) record('error', 'repo_tree_missing', 'repo', 'repo.tree is missing or is not a full 40/64-hex git object id.');
  if (!repo.branch) record('error', 'repo_branch_missing', 'repo', 'repo.branch is missing or empty.');
  const channelValid = typeof repo.channel === 'string' && SOURCE_TO_BUILD_CHANNELS.includes(repo.channel);
  if (!repo.channel) record('error', 'repo_channel_missing', 'repo', 'repo.channel is missing.');
  else if (!channelValid) record('error', 'repo_channel_invalid', 'repo', `repo.channel "${repo.channel}" is not one of ${SOURCE_TO_BUILD_CHANNELS.join(', ')}.`, repo.channel);

  const placement = content.channelPlacement;
  if (placement !== null && placement !== undefined) {
    if (channelValid) {
      const plan = SOURCE_TO_BUILD_CHANNEL_PLAN[repo.channel];
      if (placement.channel !== null && placement.channel !== repo.channel) {
        record('error', 'channel_placement_mismatch', 'channelPlacement', `channelPlacement.channel "${placement.channel}" does not match repo.channel "${repo.channel}".`, 'channel');
      }
      for (const field of ['bundleId', 'profileName', 'port']) {
        const value = placement[field];
        if (value !== null && value !== undefined && value !== plan[field]) {
          record('error', 'channel_placement_mismatch', 'channelPlacement', `channelPlacement.${field} (${JSON.stringify(value)}) does not belong to the ${repo.channel} channel (${JSON.stringify(plan[field])}).`, field);
        }
      }
    }
    if (placement.port !== null && (placement.port < 1 || placement.port > 65535)) {
      record('error', 'channel_placement_port_invalid', 'channelPlacement', 'channelPlacement.port must be an integer 1..65535 when provided.', 'port');
    }
  }

  const instructions = content.build?.instructions;
  if (!Array.isArray(instructions) || instructions.length === 0) {
    record('error', 'build_instructions_missing', 'build', 'build.instructions is empty; a frozen candidate needs recorded build instructions.');
  } else {
    instructions.forEach((instruction, index) => {
      if (!instruction || !instruction.command) {
        record('error', 'build_instruction_command_missing', 'build', `build.instructions[${index}].command is missing.`, String(index));
      }
    });
  }

  if (!content.build?.builtAt) {
    record('error', 'build_timestamp_missing_or_invalid', 'build', 'build.builtAt is missing or is not a zone-qualified ISO-8601 timestamp.');
  } else if (content.assembledAt) {
    const builtMs = Date.parse(content.build.builtAt);
    const assembledMs = Date.parse(content.assembledAt);
    if (Number.isFinite(builtMs) && Number.isFinite(assembledMs) && builtMs > assembledMs + 60_000) {
      record('error', 'build_timestamp_future', 'build', 'build.builtAt is later than the injected assembly time (more than 60s skew).', content.build.builtAt);
    }
  }

  if (!isPlainObject(content.runtime) || Object.keys(content.runtime).length === 0) {
    record('error', 'runtime_missing', 'runtime', 'runtime is missing; record the runtime/toolchain versions used for this build.');
  } else if (!content.runtime.node) {
    record('error', 'runtime_node_missing', 'runtime', 'runtime.node is missing; the Node version must be recorded.');
  }
  if (!isPlainObject(content.toolchain) || Object.keys(content.toolchain).length === 0) {
    record('error', 'toolchain_missing', 'toolchain', 'toolchain is missing; record the toolchain versions used for this build.');
  }

  const dependencies = isPlainObject(content.dependencies) ? content.dependencies : {};
  const packages = Array.isArray(dependencies.packages) ? dependencies.packages : [];
  if (packages.length === 0) {
    record('error', 'dependency_packages_missing', 'dependencies', 'dependencies.packages is empty; record at least one package name and version.');
  } else {
    const seenNames = new Set();
    packages.forEach((pkg, index) => {
      const name = pkg?.name;
      if (!name || !pkg?.version) {
        record('error', 'dependency_package_invalid', 'dependencies', `dependencies.packages[${index}] needs both a name and a version.`, name ?? String(index));
      }
      if (name) {
        if (seenNames.has(name)) record('error', 'dependency_package_duplicate', 'dependencies', `dependencies.packages has duplicate package name "${name}".`, name);
        seenNames.add(name);
      }
    });
    if (!isSortedBy(packages, (pkg) => pkg?.name ?? '')) {
      record('error', 'dependency_packages_unsorted', 'dependencies', 'dependencies.packages must be sorted by name for a canonical manifest.');
    }
  }
  const lock = isPlainObject(dependencies.lock) ? dependencies.lock : {};
  if (!lock.sha256) {
    record('error', 'dependency_lock_missing', 'dependencies', 'dependencies.lock.sha256 is missing or is not a 64-hex SHA-256 of the lock file.');
  }

  const schemaState = isPlainObject(content.schemaState) ? content.schemaState : {};
  const migrations = Array.isArray(schemaState.migrations) ? schemaState.migrations : [];
  if (migrations.length === 0) {
    record('error', 'schema_migrations_missing', 'schemaState', 'schemaState.migrations is empty; record the migration files and their hashes.');
  } else {
    const ids = new Set();
    const ordinals = new Set();
    migrations.forEach((migration, index) => {
      const ref = migration?.id ?? String(index);
      const id = migration?.id;
      const ordinal = migration?.ordinal;
      if (!id || !Number.isInteger(ordinal) || ordinal < 1) {
        record('error', 'schema_migration_invalid', 'schemaState', `schemaState.migrations[${index}] needs a non-empty id and a positive integer ordinal.`, ref);
      }
      if (id) {
        if (ids.has(id)) record('error', 'schema_migration_duplicate_id', 'schemaState', `schemaState.migrations has duplicate id "${id}".`, id);
        ids.add(id);
      }
      if (Number.isInteger(ordinal)) {
        if (ordinals.has(ordinal)) record('error', 'schema_migration_duplicate_ordinal', 'schemaState', `schemaState.migrations has duplicate ordinal ${ordinal}.`, ref);
        ordinals.add(ordinal);
      }
      if (!migration?.sha256) {
        record('error', 'schema_migration_hash_missing', 'schemaState', `schemaState.migrations entry "${ref}" is missing its 64-hex SHA-256.`, ref);
      }
    });
    if (!isSortedBy(migrations, (migration) => migration?.ordinal ?? 0)) {
      record('error', 'schema_migrations_unsorted', 'schemaState', 'schemaState.migrations must be sorted by ordinal for a canonical manifest.');
    }
    const last = migrations[migrations.length - 1];
    if (!schemaState.head) {
      record('error', 'schema_head_missing', 'schemaState', 'schemaState.head is missing; record the applied migration head.');
    } else if (last && Number.isInteger(last.ordinal) && last.id && schemaState.head !== last.id) {
      record('error', 'schema_head_mismatch', 'schemaState', `schemaState.head "${schemaState.head}" does not match the highest-ordinal migration "${last.id}".`, schemaState.head);
    }
  }

  const platforms = Array.isArray(content.platforms) ? content.platforms : [];
  if (platforms.length === 0) {
    record('error', 'platforms_missing', 'platforms', 'platforms is empty; declare at least one supported OS/arch and any unavailable platform.');
  } else {
    const seenPlatforms = new Set();
    let supportedCount = 0;
    platforms.forEach((platform, index) => {
      const os = platform?.os;
      const arch = platform?.arch;
      const support = platform?.support;
      if (!os || !arch || !SOURCE_TO_BUILD_PLATFORM_SUPPORT.includes(support)) {
        record('error', 'platform_invalid', 'platforms', `platforms[${index}] needs os, arch and support (${SOURCE_TO_BUILD_PLATFORM_SUPPORT.join('|')}).`, `${os ?? ''}/${arch ?? ''}`);
        return;
      }
      const key = platformKey(os, arch);
      if (seenPlatforms.has(key)) record('error', 'platform_duplicate', 'platforms', `platforms has a duplicate ${os}/${arch} entry.`, `${os}/${arch}`);
      seenPlatforms.add(key);
      if (support === 'supported') supportedCount += 1;
      else record('pending', 'platform_unavailable_pending', 'platforms', `Platform ${os}/${arch} is declared unavailable: its verification stays pending and is never inferred tested.`, `${os}/${arch}`);
    });
    if (supportedCount === 0) record('error', 'platform_none_supported', 'platforms', 'platforms declares no supported OS/arch entry.');
    if (!isSortedBy(platforms, (platform) => `${platform?.os ?? ''}\u0000${platform?.arch ?? ''}`)) {
      record('error', 'platforms_unsorted', 'platforms', 'platforms must be sorted by os then arch for a canonical manifest.');
    }
  }

  if (!isPlainObject(content.hardware) || Object.keys(content.hardware).length === 0) {
    record('error', 'hardware_missing', 'hardware', 'hardware is missing; record the hardware facts of the build/test host.');
  }
  if (!isPlainObject(content.testProfile) || Object.keys(content.testProfile).length === 0) {
    record('error', 'test_profile_missing', 'testProfile', 'testProfile is missing; record the test profile used for this candidate.');
  }

  const flags = content.effectiveFlags;
  if (!isPlainObject(flags) || Object.keys(flags).length === 0) {
    record('error', 'effective_flags_missing', 'effectiveFlags', 'effectiveFlags is empty; record the effective feature flags.');
  } else {
    for (const flag of Object.keys(flags).sort(compareStrings)) {
      if (typeof flags[flag] !== 'boolean') {
        record('error', 'effective_flag_value_invalid', 'effectiveFlags', `effectiveFlags.${flag} is not a boolean; an unknown flag value is not OFF.`, flag);
      }
    }
  }

  const source = isPlainObject(content.source) ? content.source : {};
  const files = Array.isArray(source.files) ? source.files : [];
  if (files.length === 0) {
    record('error', 'source_manifest_missing', 'source', 'source.files is empty; record the source file hash manifest.');
  } else {
    const seenPaths = new Set();
    let sum = 0;
    files.forEach((file, index) => {
      const ref = file?.path ?? String(index);
      if (!file?.path || !Number.isInteger(file?.size) || file.size < 0 || !file?.sha256) {
        record('error', 'source_file_invalid', 'source', `source.files[${index}] needs a path, a non-negative integer size and a 64-hex SHA-256.`, ref);
      }
      if (file?.path) {
        if (seenPaths.has(file.path)) record('error', 'source_file_duplicate', 'source', `source.files has duplicate path "${file.path}".`, file.path);
        seenPaths.add(file.path);
      }
      if (Number.isInteger(file?.size)) sum += file.size;
    });
    if (source.fileCount !== files.length) {
      record('error', 'source_file_count_mismatch', 'source', `source.fileCount ${JSON.stringify(source.fileCount)} does not match the ${files.length} recorded source files.`);
    }
    if (source.totalBytes !== sum) {
      record('error', 'source_total_bytes_mismatch', 'source', `source.totalBytes ${JSON.stringify(source.totalBytes)} does not match the sum of listed file sizes (${sum}).`);
    }
    if (!isSortedBy(files, (file) => file?.path ?? '')) {
      record('error', 'source_files_unsorted', 'source', 'source.files must be sorted by path for a canonical manifest.');
    }
  }

  const artifacts = Array.isArray(content.artifacts) ? content.artifacts : [];
  const platformsByKey = new Map();
  for (const platform of platforms) {
    if (platform?.os && platform?.arch) platformsByKey.set(platformKey(platform.os, platform.arch), platform);
  }
  const supportedPlatformKeys = new Set(
    platforms.filter((platform) => platform?.support === 'supported' && platform?.os && platform?.arch)
      .map((platform) => platformKey(platform.os, platform.arch)),
  );
  const covered = new Set();
  if (artifacts.length === 0) {
    record('error', 'artifact_missing', 'artifacts', 'artifacts is empty; no DMG/ZIP artifact claim was supplied.');
  } else {
    const seenNames = new Set();
    artifacts.forEach((artifact, index) => {
      const ref = artifact?.name ?? String(index);
      const name = artifact?.name;
      const format = artifact?.format;
      const os = artifact?.os;
      const arch = artifact?.arch;
      if (!name || !format || !os || !arch || !artifact?.sha256 || !Number.isInteger(artifact?.size) || artifact.size <= 0) {
        record('error', 'artifact_invalid', 'artifacts', `artifacts[${index}] needs a name, format, os, arch, positive integer size and 64-hex SHA-256.`, ref);
      }
      if (format && !SOURCE_TO_BUILD_ARTIFACT_FORMATS.includes(format)) {
        record('error', 'artifact_format_invalid', 'artifacts', `artifact "${ref}" has unsupported format "${format}" (expected dmg or zip).`, ref);
      }
      if (name && format && !name.toLowerCase().endsWith(`.${format}`)) {
        record('error', 'artifact_extension_mismatch', 'artifacts', `artifact "${name}" does not end with .${format}.`, ref);
      }
      if (format === 'dmg' && os && os !== 'darwin') {
        record('error', 'artifact_format_platform_mismatch', 'artifacts', `artifact "${ref}" is a DMG but its platform os is "${os}" (DMG is macOS-only).`, ref);
      }
      if (name) {
        if (seenNames.has(name)) record('error', 'artifact_duplicate_name', 'artifacts', `artifacts has duplicate name "${name}".`, name);
        seenNames.add(name);
      }
      if (artifact?.channel && repo.channel && artifact.channel !== repo.channel) {
        record('error', 'artifact_channel_mismatch', 'artifacts', `artifact "${ref}" belongs to the ${artifact.channel} channel, not the manifest ${repo.channel} channel.`, ref);
      }
      if (os && arch) {
        const key = platformKey(os, arch);
        if (supportedPlatformKeys.has(key)) covered.add(key);
        else if (platformsByKey.has(key)) {
          record('error', 'artifact_platform_unsupported', 'artifacts', `artifact "${ref}" targets ${os}/${arch}, which is declared unavailable.`, ref);
        } else {
          record('error', 'artifact_platform_unsupported', 'artifacts', `artifact "${ref}" targets ${os}/${arch}, which is not a declared supported platform.`, ref);
        }
      }
    });
    if (!isSortedBy(artifacts, (artifact) => artifact?.name ?? '')) {
      record('error', 'artifacts_unsorted', 'artifacts', 'artifacts must be sorted by name for a canonical manifest.');
    }
  }
  for (const key of [...supportedPlatformKeys].sort(compareStrings)) {
    if (!covered.has(key)) {
      const [os, arch] = key.split('\u0000');
      record('error', 'artifact_missing_for_platform', 'artifacts', `No artifact claims the declared supported platform ${os}/${arch}.`, `${os}/${arch}`);
    }
  }

  const signing = content.signing;
  if (!signing) {
    record('error', 'signing_missing', 'signing', 'signing is missing; record the signing/notarization/ad-hoc state (unknown is not signed).');
  } else {
    const mode = signing.mode;
    if (!mode || !SOURCE_TO_BUILD_SIGNING_MODES.includes(mode)) {
      record('error', 'signing_mode_invalid', 'signing', `signing.mode "${mode}" is not one of ${SOURCE_TO_BUILD_SIGNING_MODES.join(', ')}.`, mode);
    } else if (mode === 'developer-id') {
      if (signing.developerId !== true) record('error', 'signing_developer_id_missing', 'signing', 'signing.mode developer-id requires developerId:true; it must not be assumed.');
      if (signing.notarized !== true) record('pending', 'signing_notarized_missing', 'signing', 'signing.mode developer-id has no notarized:true attestation; notarization stays pending.');
      if (signing.verified !== true) record('pending', 'signing_verification_missing', 'signing', 'signing.mode developer-id has no verified:true attestation; signature verification stays pending.');
    } else if (mode === 'ad-hoc' || mode === 'unsigned') {
      const claimed = ['developerId', 'notarized', 'verified'].filter((field) => signing[field] === true);
      if (claimed.length > 0) {
        record('error', 'signing_overclaim', 'signing', `signing.mode ${mode} cannot claim ${claimed.join(', ')}; an ad-hoc/unsigned build is not Developer ID signed, notarized or verified.`, mode);
      } else {
        record('pending', 'signing_not_release_qualified', 'signing', `signing.mode ${mode} is not Developer ID signed and notarized: it is not release-qualified.`, mode);
      }
    } else if (mode === 'unknown') {
      record('pending', 'signing_state_unknown', 'signing', 'signing.mode is unknown; signing state is not attested and is not treated as signed.', 'unknown');
    }
  }

  if (!isPlainObject(content.buildEnvironment) || Object.keys(content.buildEnvironment).length === 0) {
    record('error', 'build_environment_missing', 'buildEnvironment', 'buildEnvironment is empty; record the redacted build environment facts.');
  }

  const gates = Array.isArray(content.releaseGates) ? content.releaseGates : [];
  if (gates.length === 0) {
    record('error', 'release_gates_missing', 'releaseGates', 'releaseGates is empty; record the release gate statuses and their blocks.');
  } else {
    const seenGateIds = new Set();
    const requiredStatusCounts = {};
    gates.forEach((gate, index) => {
      const ref = gate?.id ?? String(index);
      const id = gate?.id;
      const status = gate?.status;
      if (!id) record('error', 'release_gate_id_missing', 'releaseGates', `releaseGates[${index}] has no id.`, ref);
      if (id) {
        if (seenGateIds.has(id)) record('error', 'release_gate_duplicate_id', 'releaseGates', `releaseGates has duplicate id "${id}".`, id);
        seenGateIds.add(id);
      }
      if (!status || !SOURCE_TO_BUILD_RELEASE_GATE_STATUSES.includes(status)) {
        record('error', 'release_gate_status_invalid', 'releaseGates', `release gate "${ref}" has invalid status "${status}".`, ref);
        return;
      }
      if (gate.required) {
        requiredStatusCounts[status] = (requiredStatusCounts[status] ?? 0) + 1;
        if (status === 'passed') {
          if (!gate.evidence) record('error', 'release_gate_evidence_missing', 'releaseGates', `required release gate "${ref}" is marked passed without an evidence reference.`, ref);
        } else if (status === 'failed') {
          record('error', 'release_gate_failed', 'releaseGates', `required release gate "${ref}" failed.`, ref);
        } else if (status === 'blocked') {
          record('error', 'release_gate_blocked', 'releaseGates', `required release gate "${ref}" is blocked.`, ref);
        } else if (status === 'skipped') {
          record('pending', 'release_gate_skipped', 'releaseGates', `required release gate "${ref}" was skipped; a mandatory skip is not a pass and must be investigated.`, ref);
        } else if (status === 'simulated') {
          record('pending', 'release_gate_simulated', 'releaseGates', `required release gate "${ref}" was only simulated; simulation is not a pass.`, ref);
        } else if (status === 'unverified') {
          record('pending', 'release_gate_unverified', 'releaseGates', `required release gate "${ref}" is unverified.`, ref);
        } else if (status === 'pending') {
          record('pending', 'release_gate_pending', 'releaseGates', `required release gate "${ref}" is still pending.`, ref);
        }
      } else if (status !== 'passed') {
        record('info', 'release_gate_optional_not_passed', 'releaseGates', `optional release gate "${ref}" has status ${status}.`, ref);
      }
    });
    if (!isSortedBy(gates, (gate) => gate?.id ?? '')) {
      record('error', 'release_gates_unsorted', 'releaseGates', 'releaseGates must be sorted by id for a canonical manifest.');
    }
  }

  const leaks = [];
  scanForLeaks(content, '', leaks);
  if (leaks.length > 0) {
    const kinds = [...new Set(leaks.flatMap((leak) => leak.kinds))].sort(compareStrings).join(', ');
    record('error', 'manifest_contains_private_data', 'redaction', `Manifest content still matches secret/private-path pattern(s) at ${leaks.length} path(s): ${kinds}.`, leaks[0].path);
  }

  return sortFindings(findings);
}

/* ------------------------------------------------------------------------- */
/* Assembler + injected-clock factory                                         */
/* ------------------------------------------------------------------------- */

/**
 * Assemble a source-to-build / release manifest from caller-supplied facts.
 * `options.now` or `options.clock()` supplies the assembly time (exactly one).
 * Missing evidence never throws: it stays null/empty and validation reports a
 * blocker in the manifest's own releaseGate summary. Unsafe source paths and
 * artifact names throw because they must never be baked into a manifest.
 */
export function assembleSourceToBuildManifest(candidate, options = {}) {
  const nowMs = resolveInjectedNow(options);
  const content = normalizeCandidate(candidate);
  content.assembledAt = isoAt(nowMs);

  const baseFindings = computeContentFindings(content);
  content.releaseGate = buildGate(baseFindings);

  const digest = sha256Text(canonicalJson(content));
  const manifest = { ...content, digest };
  return deepFreeze(manifest);
}

/**
 * Injected-clock factory. `clock()` is called exactly once per `assemble()`.
 */
export function createSourceToBuildManifestAssembler(options = {}) {
  if (!isPlainObject(options)) fail('source-to-build-manifest/invalid-options', 'options must be a plain object.');
  if (typeof options.clock !== 'function') {
    fail('source-to-build-manifest/clock-required', 'createSourceToBuildManifestAssembler requires options.clock().');
  }
  let calls = 0;
  return Object.freeze({
    schema: SOURCE_TO_BUILD_MANIFEST_SCHEMA,
    version: SOURCE_TO_BUILD_MANIFEST_VERSION,
    assemble(candidate) {
      calls += 1;
      const now = options.clock();
      return assembleSourceToBuildManifest(candidate, { now });
    },
    clockCalls() {
      return calls;
    },
  });
}

/* ------------------------------------------------------------------------- */
/* Digest + validator                                                         */
/* ------------------------------------------------------------------------- */

/**
 * Canonical manifest digest: SHA-256 of canonical JSON over every manifest
 * field except `digest` itself. A stored digest is never trusted as input.
 */
export function digestSourceToBuildManifest(manifest) {
  if (!isPlainObject(manifest)) fail('source-to-build-manifest/invalid-manifest', 'manifest must be a plain object.');
  const copy = {};
  for (const key of Object.keys(manifest)) {
    if (key !== 'digest') copy[key] = manifest[key];
  }
  return sha256Text(canonicalJson(copy));
}

const MANIFEST_TOP_LEVEL_KEYS = Object.freeze([
  'schema', 'version', 'candidate', 'repo', 'channelPlacement', 'build', 'runtime',
  'toolchain', 'dependencies', 'schemaState', 'platforms', 'hardware', 'testProfile',
  'effectiveFlags', 'source', 'artifacts', 'signing', 'buildEnvironment', 'redactions',
  'releaseGates', 'releaseGate', 'assembledAt', 'digest',
]);

function validateAttestations(manifest, attestations, add) {
  if (!isPlainObject(attestations)) {
    add('error', 'attestations_invalid', 'attestations', 'attestations must be a plain object when provided.');
    return;
  }

  // ---- source ----------------------------------------------------------
  const sourceAtt = Array.isArray(attestations.source)
    ? attestations.source
    : (isPlainObject(attestations.source) && Array.isArray(attestations.source.files) ? attestations.source.files : null);
  if (sourceAtt !== null) {
    const sourceFiles = Array.isArray(manifest.source?.files) ? manifest.source.files : [];
    const claimed = new Map(sourceFiles.filter((file) => file && file.path).map((file) => [file.path, file]));
    const seen = new Set();
    for (const entry of sourceAtt) {
      if (!isPlainObject(entry) || typeof entry.path !== 'string') {
        add('error', 'source_attestation_invalid', 'attestations.source', 'Each source attestation entry needs a path and a SHA-256.');
        continue;
      }
      const path = entry.path;
      if (seen.has(path)) {
        add('error', 'source_attestation_duplicate', 'attestations.source', `Source attestation lists "${path}" more than once.`, path);
        continue;
      }
      seen.add(path);
      const claim = claimed.get(path);
      if (!claim) {
        add('error', 'source_file_attested_unexpected', 'attestations.source', `Observed source file "${path}" is not in the manifest source manifest.`, path);
        continue;
      }
      const sha = hashOrNull(entry.sha256);
      if (sha === null) {
        add('error', 'source_attestation_incomplete', 'attestations.source', `Source attestation for "${path}" has no valid 64-hex SHA-256.`, path);
      } else if (claim.sha256 && sha !== claim.sha256) {
        add('error', 'source_sha256_attested_mismatch', 'attestations.source', `Attested SHA-256 for source file "${path}" does not match the manifest claim.`, path);
      }
      if (Number.isInteger(entry.size) && claim.size !== entry.size) {
        add('error', 'source_size_attested_mismatch', 'attestations.source', `Attested size for source file "${path}" (${entry.size}) does not match the manifest claim (${claim.size}).`, path);
      }
    }
    for (const path of claimed.keys()) {
      if (!seen.has(path)) {
        add('error', 'source_file_attested_missing', 'attestations.source', `Manifest source file "${path}" was not found in the supplied source attestation.`, path);
      }
    }
  }

  // ---- artifacts -------------------------------------------------------
  if (Array.isArray(attestations.artifacts)) {
    const claimed = new Map((Array.isArray(manifest.artifacts) ? manifest.artifacts : []).filter((artifact) => artifact && artifact.name).map((artifact) => [artifact.name, artifact]));
    const seen = new Set();
    for (const entry of attestations.artifacts) {
      if (!isPlainObject(entry) || typeof entry.name !== 'string') {
        add('error', 'artifact_attestation_invalid', 'attestations.artifacts', 'Each artifact attestation entry needs a name and a SHA-256.');
        continue;
      }
      const name = entry.name;
      if (seen.has(name)) {
        add('error', 'artifact_attestation_duplicate', 'attestations.artifacts', `Artifact attestation lists "${name}" more than once.`, name);
        continue;
      }
      seen.add(name);
      const claim = claimed.get(name);
      if (!claim) {
        add('error', 'artifact_attested_unexpected', 'attestations.artifacts', `Observed artifact "${name}" is not claimed by the manifest.`, name);
        continue;
      }
      const sha = hashOrNull(entry.sha256);
      if (sha === null) {
        add('error', 'artifact_attestation_incomplete', 'attestations.artifacts', `Artifact attestation for "${name}" has no valid 64-hex SHA-256.`, name);
      } else if (claim.sha256 && sha !== claim.sha256) {
        add('error', 'artifact_sha256_attested_mismatch', 'attestations.artifacts', `Attested SHA-256 for artifact "${name}" does not match the manifest claim.`, name);
      }
      if (Number.isInteger(entry.size) && claim.size !== entry.size) {
        add('error', 'artifact_size_attested_mismatch', 'attestations.artifacts', `Attested size for artifact "${name}" (${entry.size}) does not match the manifest claim (${claim.size}).`, name);
      }
    }
    for (const name of claimed.keys()) {
      if (!seen.has(name)) {
        add('error', 'artifact_attested_missing', 'attestations.artifacts', `Manifest artifact "${name}" was not found in the supplied artifact attestation.`, name);
      }
    }
  }

  // ---- dependencies ----------------------------------------------------
  if (isPlainObject(attestations.dependencies)) {
    const depAtt = attestations.dependencies;
    const attestedLock = hashOrNull(
      (isPlainObject(depAtt.lock) ? depAtt.lock.sha256 : null) ?? depAtt.lockSha256 ?? depAtt.lock,
    );
    const claimedLock = manifest.dependencies?.lock?.sha256 ?? null;
    if (attestedLock !== null && claimedLock !== null && attestedLock !== claimedLock) {
      add('error', 'dependency_lock_attested_mismatch', 'attestations.dependencies', 'Attested dependency lock SHA-256 does not match the manifest dependency lock hash.', 'lock');
    }
    if (Array.isArray(depAtt.packages)) {
      const claimed = new Map((Array.isArray(manifest.dependencies?.packages) ? manifest.dependencies.packages : []).filter((pkg) => pkg && pkg.name).map((pkg) => [pkg.name, pkg]));
      const seen = new Set();
      for (const entry of depAtt.packages) {
        if (!isPlainObject(entry) || typeof entry.name !== 'string') {
          add('error', 'dependency_attestation_invalid', 'attestations.dependencies', 'Each dependency attestation entry needs a name and a version.');
          continue;
        }
        const name = entry.name;
        if (seen.has(name)) {
          add('error', 'dependency_attestation_duplicate', 'attestations.dependencies', `Dependency attestation lists "${name}" more than once.`, name);
          continue;
        }
        seen.add(name);
        const claim = claimed.get(name);
        if (!claim) {
          add('error', 'dependency_attested_unexpected', 'attestations.dependencies', `Observed dependency "${name}" is not claimed by the manifest.`, name);
          continue;
        }
        if (typeof entry.version !== 'string' || entry.version !== claim.version) {
          add('error', 'dependency_version_attested_mismatch', 'attestations.dependencies', `Attested version for dependency "${name}" does not match the manifest claim (${claim.version}).`, name);
        }
      }
      for (const name of claimed.keys()) {
        if (!seen.has(name)) add('error', 'dependency_attested_missing', 'attestations.dependencies', `Manifest dependency "${name}" was not found in the supplied dependency attestation.`, name);
      }
    }
  }

  // ---- schema ----------------------------------------------------------
  if (isPlainObject(attestations.schema)) {
    const schemaAtt = attestations.schema;
    if (typeof schemaAtt.head === 'string' && manifest.schemaState?.head && schemaAtt.head !== manifest.schemaState.head) {
      add('error', 'schema_head_attested_mismatch', 'attestations.schema', `Attested schema head "${schemaAtt.head}" does not match the manifest head "${manifest.schemaState.head}".`, 'head');
    }
    if (Array.isArray(schemaAtt.migrations)) {
      const claimed = new Map((Array.isArray(manifest.schemaState?.migrations) ? manifest.schemaState.migrations : []).filter((migration) => migration && migration.id).map((migration) => [migration.id, migration]));
      const seen = new Set();
      for (const entry of schemaAtt.migrations) {
        const id = typeof entry === 'string' ? entry : (isPlainObject(entry) ? entry.id : null);
        if (typeof id !== 'string' || id.length === 0) {
          add('error', 'schema_attestation_invalid', 'attestations.schema', 'Each schema migration attestation entry needs an id.');
          continue;
        }
        if (seen.has(id)) {
          add('error', 'schema_attestation_duplicate', 'attestations.schema', `Schema attestation lists migration "${id}" more than once.`, id);
          continue;
        }
        seen.add(id);
        const claim = claimed.get(id);
        if (!claim) {
          add('error', 'schema_migration_attested_unexpected', 'attestations.schema', `Observed migration "${id}" is not in the manifest schema state.`, id);
          continue;
        }
        const sha = isPlainObject(entry) ? hashOrNull(entry.sha256) : null;
        if (sha !== null && claim.sha256 && sha !== claim.sha256) {
          add('error', 'schema_migration_sha_attested_mismatch', 'attestations.schema', `Attested SHA-256 for migration "${id}" does not match the manifest claim.`, id);
        }
      }
      for (const id of claimed.keys()) {
        if (!seen.has(id)) add('error', 'schema_migration_attested_missing', 'attestations.schema', `Manifest migration "${id}" was not found in the supplied schema attestation.`, id);
      }
    }
  }

  // ---- effective flags -------------------------------------------------
  if (isPlainObject(attestations.flags)) {
    const claimed = isPlainObject(manifest.effectiveFlags) ? manifest.effectiveFlags : {};
    for (const flag of Object.keys(attestations.flags).sort(compareStrings)) {
      if (!claimed || !(flag in claimed)) {
        add('error', 'flag_attested_unexpected', 'attestations.flags', `Observed effective flag "${flag}" is not recorded in the manifest.`, flag);
        continue;
      }
      if (attestations.flags[flag] !== claimed[flag]) {
        add('error', 'flag_attested_value_mismatch', 'attestations.flags', `Attested effective value for flag "${flag}" does not match the manifest claim.`, flag);
      }
    }
    for (const flag of Object.keys(claimed).sort(compareStrings)) {
      if (!(flag in attestations.flags)) {
        add('error', 'flag_attested_missing', 'attestations.flags', `Manifest effective flag "${flag}" is missing from the supplied flag attestation.`, flag);
      }
    }
  }
}

/**
 * Validate a manifest's shape, digest, internal consistency, release-gate
 * summary and (optionally) consistency with independent attestations.
 *
 * The returned report is deterministic and deep-frozen. `valid` is true only
 * when no error-severity finding exists. `releaseReady` is true only when the
 * gate status is `ready` (no error and no pending finding).
 */
export function validateSourceToBuildManifest(manifest, options = {}) {
  const findings = [];
  const add = (severity, code, section, message, ref = null) => {
    findings.push({ severity, code, section, ref: ref === null ? null : String(ref), message });
  };

  if (!isPlainObject(manifest)) {
    add('error', 'manifest_not_object', 'manifest', 'The manifest is not a plain object.');
    const gate = buildGate(findings);
    return deepFreeze({
      schema: SOURCE_TO_BUILD_VALIDATION_SCHEMA,
      version: SOURCE_TO_BUILD_MANIFEST_VERSION,
      manifestSchema: null,
      manifestDigest: null,
      recomputedDigest: null,
      digestValid: false,
      valid: false,
      gateStatus: gate.status,
      releaseReady: false,
      findings: sortFindings(findings),
      blocks: gate.blocks,
      summary: { errors: 1, pending: 0, info: 0 },
      attestationsProvided: false,
    });
  }

  if (options === undefined) options = {};
  if (!isPlainObject(options)) {
    add('error', 'validation_options_invalid', 'options', 'options must be a plain object when provided.');
    options = {};
  }

  if (manifest.schema !== SOURCE_TO_BUILD_MANIFEST_SCHEMA) {
    add('error', 'manifest_schema_unsupported', 'manifest', `manifest.schema ${JSON.stringify(manifest.schema)} is not ${JSON.stringify(SOURCE_TO_BUILD_MANIFEST_SCHEMA)}.`);
  }
  if (manifest.version !== SOURCE_TO_BUILD_MANIFEST_VERSION) {
    add('error', 'manifest_version_unsupported', 'manifest', `manifest.version ${JSON.stringify(manifest.version)} is not ${SOURCE_TO_BUILD_MANIFEST_VERSION}.`);
  }
  for (const key of Object.keys(manifest).sort(compareStrings)) {
    if (!MANIFEST_TOP_LEVEL_KEYS.includes(key)) {
      add('error', 'manifest_unknown_field', 'manifest', `manifest has unknown top-level field "${key}".`, key);
    }
  }

  // ---- digest ----------------------------------------------------------
  let recomputedDigest = null;
  let canonicalizable = true;
  try {
    recomputedDigest = digestSourceToBuildManifest(manifest);
  } catch {
    canonicalizable = false;
    add('error', 'manifest_not_canonicalizable', 'manifest', 'The manifest cannot be encoded as canonical JSON (non-finite number, unsupported type or cycle).');
  }
  const digestFormatOk = typeof manifest.digest === 'string' && DIGEST_FORMAT.test(manifest.digest);
  if (!digestFormatOk) {
    add('error', 'manifest_digest_missing_or_invalid', 'digest', 'manifest.digest is missing or is not "sha256:<64 lowercase hex>".');
  }
  const digestValid = canonicalizable && digestFormatOk && manifest.digest === recomputedDigest;
  if (canonicalizable && digestFormatOk && manifest.digest !== recomputedDigest) {
    add('error', 'manifest_digest_mismatch', 'digest', 'manifest.digest does not match the canonical SHA-256 of the manifest content: the manifest was changed after assembly.');
  }

  // ---- content consistency (same base check the assembler records) -----
  const content = {};
  for (const key of Object.keys(manifest)) {
    if (key !== 'digest' && key !== 'releaseGate') content[key] = manifest[key];
  }
  const baseFindings = computeContentFindings(content);
  for (const finding of baseFindings) findings.push(finding);

  // ---- declared release gate summary consistency -----------------------
  const expectedGate = buildGate(baseFindings);
  const declaredGate = manifest.releaseGate;
  if (!isPlainObject(declaredGate) || typeof declaredGate.status !== 'string' || !Array.isArray(declaredGate.blocks)) {
    add('error', 'release_gate_summary_missing', 'releaseGate', 'manifest.releaseGate must carry the assembled { status, blocks } summary.');
  } else {
    let matches = declaredGate.status === expectedGate.status;
    if (matches) {
      try {
        matches = canonicalJson(declaredGate.blocks) === canonicalJson(expectedGate.blocks);
      } catch {
        matches = false;
      }
    }
    if (!matches) {
      add('error', 'release_gate_summary_mismatch', 'releaseGate', 'manifest.releaseGate does not match the gate status/blocks recomputed from the manifest content.');
    }
  }

  // ---- optional independent attestations -------------------------------
  const attestations = options.attestations;
  if (attestations !== undefined) validateAttestations(manifest, attestations, add);

  // ---- optional required flags -----------------------------------------
  if (options.requiredFlags !== undefined) {
    if (!Array.isArray(options.requiredFlags) || options.requiredFlags.some((flag) => typeof flag !== 'string' || flag.length === 0)) {
      add('error', 'required_flags_invalid', 'options', 'options.requiredFlags must be an array of non-empty flag names.');
    } else {
      const flags = isPlainObject(manifest.effectiveFlags) ? manifest.effectiveFlags : {};
      for (const flag of [...new Set(options.requiredFlags)].sort(compareStrings)) {
        if (!(flag in flags)) {
          add('error', 'required_flag_missing', 'effectiveFlags', `Required effective flag "${flag}" is not recorded.`, flag);
        } else if (flags[flag] !== true) {
          add('error', 'required_flag_not_enabled', 'effectiveFlags', `Required effective flag "${flag}" is not enabled (attested value is not true).`, flag);
        }
      }
    }
  }

  const sorted = sortFindings(findings);
  const gate = buildGate(sorted);
  const errors = sorted.filter((finding) => finding.severity === 'error').length;
  const pending = sorted.filter((finding) => finding.severity === 'pending').length;
  const info = sorted.filter((finding) => finding.severity === 'info').length;

  return deepFreeze({
    schema: SOURCE_TO_BUILD_VALIDATION_SCHEMA,
    version: SOURCE_TO_BUILD_MANIFEST_VERSION,
    manifestSchema: manifest.schema ?? null,
    manifestDigest: typeof manifest.digest === 'string' ? manifest.digest : null,
    recomputedDigest,
    digestValid,
    valid: errors === 0,
    gateStatus: gate.status,
    releaseReady: gate.status === 'ready',
    findings: sorted,
    blocks: gate.blocks,
    summary: { errors, pending, info },
    attestationsProvided: attestations !== undefined,
  });
}

/* ------------------------------------------------------------------------- */
/* Candidate-build diff                                                       */
/* ------------------------------------------------------------------------- */

function escapePointerSegment(segment) {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

function isIgnoredPath(path, ignore) {
  for (const prefix of ignore) {
    const clean = String(prefix).replace(/^\/+/, '');
    if (clean === '' || path === clean || path.startsWith(`${clean}/`)) return true;
  }
  return false;
}

function collectDiff(left, right, path, ignore, out) {
  if (isIgnoredPath(path, ignore)) return;
  if (left === undefined && right === undefined) return;
  if (left === undefined) {
    out.push({ path, section: path.split('/')[0] || '', kind: 'added', before: null, after: cloneJson(right, path) });
    return;
  }
  if (right === undefined) {
    out.push({ path, section: path.split('/')[0] || '', kind: 'removed', before: cloneJson(left, path), after: null });
    return;
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort(compareStrings);
    for (const key of keys) {
      const child = path === '' ? escapePointerSegment(key) : `${path}/${escapePointerSegment(key)}`;
      collectDiff(left[key], right[key], child, ignore, out);
    }
    return;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i += 1) {
      const child = path === '' ? String(i) : `${path}/${i}`;
      collectDiff(left[i], right[i], child, ignore, out);
    }
    return;
  }
  let equal;
  try {
    equal = canonicalJson(left) === canonicalJson(right);
  } catch {
    equal = false;
  }
  if (!equal) {
    out.push({ path, section: path.split('/')[0] || '', kind: 'changed', before: cloneJson(left, path), after: cloneJson(right, path) });
  }
}

function assertDiffInput(manifest, side) {
  if (!isPlainObject(manifest)) {
    fail('source-to-build-manifest/invalid-diff-input', `${side} manifest must be a plain object.`, { side });
  }
  if (manifest.schema !== SOURCE_TO_BUILD_MANIFEST_SCHEMA || manifest.version !== SOURCE_TO_BUILD_MANIFEST_VERSION) {
    fail('source-to-build-manifest/invalid-diff-input', `${side} manifest has an unsupported schema/version.`, { side });
  }
  let computed = null;
  try {
    computed = digestSourceToBuildManifest(manifest);
  } catch {
    fail('source-to-build-manifest/invalid-diff-input', `${side} manifest cannot be canonicalized.`, { side });
  }
  if (typeof manifest.digest !== 'string' || manifest.digest !== computed) {
    fail('source-to-build-manifest/invalid-diff-input', `${side} manifest digest does not match its canonical content: refusing to diff a tampered manifest.`, { side });
  }
}

/**
 * Deterministic structured diff between two assembled candidate manifests.
 * Throws when either manifest's digest does not verify. Both digests are
 * reported; the diff never mutates its inputs.
 *
 * `options.ignore` accepts top-level field names or slash-separated paths
 * (for example `['assembledAt']`). Derived fields `digest` and `releaseGate`
 * are never diffed.
 */
export function diffSourceToBuildManifests(left, right, options = {}) {
  assertDiffInput(left, 'left');
  assertDiffInput(right, 'right');
  if (!isPlainObject(options)) fail('source-to-build-manifest/invalid-options', 'options must be a plain object.');
  const ignore = Array.isArray(options.ignore) ? options.ignore.filter((entry) => typeof entry === 'string') : [];

  const strip = (manifest) => {
    const out = {};
    for (const key of Object.keys(manifest)) {
      if (key === 'digest' || key === 'releaseGate') continue;
      out[key] = manifest[key];
    }
    return out;
  };

  const changes = [];
  collectDiff(strip(left), strip(right), '', ignore, changes);
  changes.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.kind, b.kind));

  const changedSections = [...new Set(changes.map((change) => change.section))].sort(compareStrings);
  const hasPrefix = (prefix) => changes.some((change) => change.path === prefix || change.path.startsWith(`${prefix}/`));

  const summary = {
    changeCount: changes.length,
    sourceChanged: hasPrefix('source'),
    artifactsChanged: hasPrefix('artifacts'),
    dependenciesChanged: hasPrefix('dependencies'),
    schemaChanged: hasPrefix('schemaState'),
    flagsChanged: hasPrefix('effectiveFlags'),
    signingChanged: hasPrefix('signing'),
    buildInstructionsChanged: hasPrefix('build/instructions'),
    buildTimestampChanged: hasPrefix('build/builtAt'),
    environmentChanged: hasPrefix('buildEnvironment'),
    gatesChanged: hasPrefix('releaseGates'),
    platformsChanged: hasPrefix('platforms'),
    runtimeChanged: hasPrefix('runtime'),
    toolchainChanged: hasPrefix('toolchain'),
    repoChanged: hasPrefix('repo'),
    channelChanged: hasPrefix('repo/channel') || hasPrefix('channelPlacement')
      || changes.some((change) => change.path.startsWith('artifacts/') && change.path.split('/').includes('channel')),
    versionChanged: hasPrefix('candidate/version') || hasPrefix('candidate/build'),
    assembledAtChanged: hasPrefix('assembledAt'),
  };

  return deepFreeze({
    schema: SOURCE_TO_BUILD_DIFF_SCHEMA,
    version: SOURCE_TO_BUILD_MANIFEST_VERSION,
    leftDigest: left.digest,
    rightDigest: right.digest,
    identical: changes.length === 0,
    changedSections,
    summary,
    changes,
  });
}

// Vanthor — canonical engineering identity for the local runtime and CLI.
//
// One source of truth for the product identity, the legacy compatibility
// aliases and the environment-prefix precedence. This module is pure data and
// pure helpers: it never reads process.env, the filesystem or the network, and
// it never logs or copies environment values.
//
// Compatibility boundary (VANTHOR-RUNTIME-IDENTITY):
// - `vanthor` is the canonical command and `VANTHOR_*` the canonical
//   environment prefix. The legacy `shall-control-center` command and
//   `SHALL_*` prefix keep working as fallbacks.
// - A canonical variable that is present always wins, even when its value is
//   the empty string. Explicit empty never falls through to the legacy name.
// - Package scopes (`@shall/*`), data directories, bundle/profile identifiers
//   and Keychain/selectors are NOT renamed here; they stay legacy-only.
// - Secret-bearing and stable-identity variables are never aliased.
//   `envAliases` / `resolveEnv*` default-deny via the explicit
//   SAFE_ENV_ALIAS_SUFFIXES allowlist and refuse secret-like suffixes
//   (classifyEnvSuffix / isSecretEnvSuffix). The CLI passes the six safe
//   literal suffixes DATA_DIR, STATE_DIR, RUN_DIR, LOG_DIR, HOST and
//   PROFILE_CONFIG. Helpers only return the value the caller asked for;
//   they never log or copy any other environment value.

export const productName = 'Vanthor';
export const displayName = 'Vanthor';
export const uppercase = 'VANTHOR';
export const machineId = 'vanthor';
export const arabic = 'فانثور';
export const tagline = 'Intelligence. Under Your Command.';
export const positioning = 'The Unified AI Operating Platform';
// Former descriptor, kept as a separate compatibility value. It is not the
// canonical tagline and must not be printed as one.
export const descriptor = 'Personal AI Engineering Operating System';
export const oldName = 'Shall Control Center';

export const canonicalIdentity = Object.freeze({
  productName,
  displayName,
  uppercase,
  machineId,
  arabic,
  tagline,
  positioning,
  descriptor,
  oldName,
});

// Names kept for compatibility. Values are identifiers, not display strings:
// they must stay stable so existing installations, data and scripts keep
// resolving to the same places.
export const legacyAliases = Object.freeze({
  oldName,
  command: 'shall-control-center',
  packageName: 'shall-control-center',
  envPrefix: 'SHALL_',
  packageScope: '@shall/*',
});

export const cliCommands = Object.freeze([machineId, legacyAliases.command]);

// ---------------------------------------------------------------------------
// Health-label compatibility
// ---------------------------------------------------------------------------

// App names the local /api/v1/health payload may carry. The channel plans use
// `Vanthor` (stable), `Vanthor Dev` and `Vanthor Beta`; the legacy
// `Shall Control Center` family stays accepted while installations upgrade.
// These are display labels only: ownership checks continue to rely on PID
// metadata, process command lines and loopback health probes.
export const channelAppNames = Object.freeze([displayName, `${displayName} Dev`, `${displayName} Beta`]);
export const legacyChannelAppNames = Object.freeze([oldName, `${oldName} Dev`, `${oldName} Beta`]);
export const acceptedHealthAppNames = Object.freeze([...channelAppNames, ...legacyChannelAppNames]);

export function isAcceptedHealthAppName(value) {
  return typeof value === 'string' && acceptedHealthAppNames.includes(value);
}

// ---------------------------------------------------------------------------
// Environment prefix resolution
// ---------------------------------------------------------------------------

export const envPrefix = `${uppercase}_`;
export const legacyEnvPrefix = legacyAliases.envPrefix;

/**
 * VSA-F3 defence in depth: only suffixes explicitly listed here may be
 * aliased to `VANTHOR_<SUFFIX>`. The list is the six configuration suffixes
 * the operations CLI already uses. Adding a name is a reviewed source edit;
 * callers can never pass a wildcard, caller-provided or secret-like suffix.
 */
export const SAFE_ENV_ALIAS_SUFFIXES = Object.freeze([
  'DATA_DIR', 'STATE_DIR', 'RUN_DIR', 'LOG_DIR', 'HOST', 'PROFILE_CONFIG',
]);

/**
 * Stable-identity selectors (Keychain channel / profile / OAuth client and
 * callback). They are never aliased to VANTHOR_*; the same list is used by
 * vanthorDataCompat's classification so both helpers stay consistent.
 */
export const STABLE_IDENTITY_ENV_SUFFIXES = Object.freeze([
  'KEYCHAIN_CHANNEL', 'PROFILE_NAME', 'CHANNEL',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI',
]);

const SECRET_ENV_TOKEN_RE = /(?:^|_)(?:SECRET|SECRETS|TOKEN|TOKENS|PASSWORD|PASSWD|PASSPHRASE|PWD|KEY|KEYS|APIKEY|API_KEY|CREDENTIAL|CREDENTIALS|COOKIE|COOKIES|AUTH|PRIVATE)(?:_|$)/i;
const ENV_SUFFIX_PATTERN = /^[A-Z][A-Z0-9_]*$/;

function normaliseEnvSuffix(spec) {
  if (typeof spec !== 'string') {
    throw new TypeError('envAliases: suffix must be a string');
  }
  let suffix = spec;
  if (suffix.startsWith(envPrefix)) suffix = suffix.slice(envPrefix.length);
  else if (suffix.startsWith(legacyEnvPrefix)) suffix = suffix.slice(legacyEnvPrefix.length);
  if (!ENV_SUFFIX_PATTERN.test(suffix)) {
    throw new TypeError(`envAliases: invalid environment variable suffix ${JSON.stringify(spec)}`);
  }
  return suffix;
}

/**
 * True when the suffix name looks like secret-bearing material (name only:
 * no environment object or value is read or printed).
 */
export function isSecretEnvSuffix(spec) {
  return SECRET_ENV_TOKEN_RE.test(normaliseEnvSuffix(spec));
}

/**
 * Default suffix classification, consistent with vanthorDataCompat:
 *   'stable-identity' — Keychain channel/profile or OAuth selector
 *   'secret'          — secret-like name (TOKEN, SECRET, PASSWORD, KEY, ...)
 *   'aliasable'       — neither of the above (still gated by the allowlist)
 */
export function classifyEnvSuffix(spec) {
  const suffix = normaliseEnvSuffix(spec);
  if (STABLE_IDENTITY_ENV_SUFFIXES.includes(suffix)) return 'stable-identity';
  if (SECRET_ENV_TOKEN_RE.test(suffix)) return 'secret';
  return 'aliasable';
}

/**
 * The candidate environment variable names for an explicitly allowlisted safe
 * suffix, canonical first. `envAliases('DATA_DIR')` and both full spellings
 * return `['VANTHOR_DATA_DIR', 'SHALL_DATA_DIR']`.
 *
 * Secret-like, stable-identity and unlisted suffixes are refused with a
 * TypeError before any environment object or value is touched.
 */
export function envAliases(spec) {
  const suffix = normaliseEnvSuffix(spec);
  if (!SAFE_ENV_ALIAS_SUFFIXES.includes(suffix)) {
    throw new TypeError(`envAliases: refusing non-allowlisted environment suffix ${JSON.stringify(suffix)}`);
  }
  return Object.freeze([`${envPrefix}${suffix}`, `${legacyEnvPrefix}${suffix}`]);
}

const hasOwn = (object, key) => object !== null
  && typeof object === 'object'
  && Object.prototype.hasOwnProperty.call(object, key);

/**
 * Resolve one environment pair and report where the value came from.
 * Precedence: canonical (when the own property is present, even '') >
 * legacy (when present) > fallback. Prototype properties are ignored and the
 * input object is never mutated. Only the identified value is returned; the
 * rest of the environment is never copied or echoed.
 */
export function resolveEnvEntry(env, spec, fallback = undefined) {
  const [canonical, legacy] = envAliases(spec);
  if (hasOwn(env, canonical) && env[canonical] !== undefined) {
    return Object.freeze({
      key: canonical,
      value: env[canonical],
      source: 'canonical',
      canonicalKey: canonical,
      legacyKey: legacy,
    });
  }
  if (hasOwn(env, legacy) && env[legacy] !== undefined) {
    return Object.freeze({
      key: legacy,
      value: env[legacy],
      source: 'legacy',
      canonicalKey: canonical,
      legacyKey: legacy,
    });
  }
  return Object.freeze({
    key: canonical,
    value: fallback,
    source: fallback === undefined ? 'unset' : 'default',
    canonicalKey: canonical,
    legacyKey: legacy,
  });
}

/** The resolved value only: `resolveEnv(env, 'DATA_DIR', fallback)`. */
export function resolveEnv(env, spec, fallback = undefined) {
  return resolveEnvEntry(env, spec, fallback).value;
}

// ---------------------------------------------------------------------------
// CLI helpers
// ---------------------------------------------------------------------------

/**
 * Map the executed script path (process.argv[1]) to the CLI identity.
 * Basenames may carry a script extension or be npm bin symlink names.
 */
export function cliInvokedAs(argv1) {
  const raw = typeof argv1 === 'string' ? argv1 : '';
  const base = raw.split(/[\\/]/).pop() ?? '';
  const name = base.replace(/\.(?:mjs|cjs|js|cmd|bat|exe|ps1)$/i, '');
  if (name === machineId) {
    return Object.freeze({ name, command: machineId, canonical: true, legacy: false });
  }
  if (name === legacyAliases.command) {
    return Object.freeze({ name, command: legacyAliases.command, canonical: false, legacy: true });
  }
  return Object.freeze({ name, command: null, canonical: false, legacy: false });
}

/** Canonical `--version` line, e.g. `Vanthor operations CLI 0.1.0`. */
export function cliVersionText(version) {
  const value = String(version ?? '').trim();
  if (!value) throw new TypeError('cliVersionText: version is required');
  return `${displayName} operations CLI ${value}`;
}

/** Deprecation notice for the legacy command alias (deterministic text). */
export function legacyAliasNotice(command = legacyAliases.command) {
  return `${command} is a deprecated compatibility alias for ${displayName}; use ${machineId} instead.`;
}

// ---------------------------------------------------------------------------
// USER_AGENT helper
// ---------------------------------------------------------------------------

/**
 * Build a safe outbound User-Agent product token: `Vanthor/<version>` with an
 * optional parenthesised comment. CR/LF and parentheses are stripped so caller
 * supplied text can never inject an additional header line.
 */
export function userAgent(version, comment = null) {
  const token = String(version ?? '').trim().replace(/[^0-9A-Za-z.+-]/g, '') || 'unknown';
  const base = `${productName}/${token}`;
  if (comment === null || comment === undefined) return base;
  const safeComment = String(comment)
    .replace(/[()\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return safeComment ? `${base} (${safeComment})` : base;
}

/**
 * V7.1 P0-11 — pure deterministic egress classification for plugin actions.
 *
 * This module closes the classification gap behind the independent egress
 * finding F-01: `POST /api/v1/plugins/:id/action` declares the destination
 * `local:plugin` for every adapter, while the Playwright adapter can open an
 * external http(s) URL and kubectl/docker can reach a remote endpoint. The
 * module turns (pluginId, actionId, params, validated catalog metadata) into a
 * stable egress classification that a caller can hand to the existing
 * execution-boundary + egress final gate. It performs no I/O and makes no
 * decision to dispatch anything.
 *
 * Purity contract (enforced by tests):
 *   - the only import is the deterministic SHA-256 primitive from
 *     `node:crypto`; no network, filesystem, database, timers, randomness or
 *     wall-clock read;
 *   - inputs are never mutated; returned objects are deeply frozen;
 *   - identical inputs always produce byte-identical results;
 *   - secrets never enter the returned descriptor or the digest preimage:
 *     URL credentials, sensitive query/fragment values and secret-named
 *     arguments are redacted before hashing or returning.
 *
 * Safety model (fail closed):
 *   - host-owned PROFILE TABLE classifies the seven local catalog adapters by
 *     action shape (fs/sqlite/git/docker/kubernetes/blender/ollama/playwright).
 *     Plugin-authored data (params, or a `metadata` value smuggled inside
 *     params) is never trusted to lower a classification;
 *   - all string arguments are scanned defensively: http(s) URLs are parsed
 *     into exact origins, loopback hosts stay local, file URLs stay local only
 *     when their authority is empty/localhost, UNC paths and opaque URL schemes
 *     (data:, blob:, javascript:, ftp:, ...) are unknown → quarantine;
 *   - one external remote origin → classification `remote` with one exact
 *     destination (`plugin_action:<pluginId>` + `origin-<sha16(origin)>`),
 *     channel `tool_call`, and a stable operation digest that binds plugin,
 *     action, effect, exact origin and the password-redacted arguments. The
 *     egress policy still has to explicitly allowlist that destination and an
 *     approval still has to bind the exact operation digest and classification;
 *     this module grants nothing;
 *   - more than one possible remote origin, an unknown/unresolvable network
 *     endpoint, a missing or unparseable URL argument, an unknown plugin action,
 *     or invalid catalog metadata → classification `unknown` (quarantine);
 *   - an explicit, host-supplied `metadata` descriptor (never read from plugin
 *     output) is validated strictly and may only add restrictions or name an
 *     exact origin for an action whose URL is not an argument. It can never
 *     downgrade an argument-derived `remote`/`unknown` classification.
 *
 * Not in this slice: runtime wiring, policy evaluation, approvals, ledger
 * writes, HTTP routes or UI. The app.js owner keeps `v7SinkGate` as-is for the
 * local case and passes this result's destination/origin/operation identity to
 * the existing remote egress path for the remote case (see the workstream doc).
 */

import { createHash } from 'node:crypto';

export const PLUGIN_EGRESS_SCHEMA = 'shall.pluginEgressClassification.v1';
export const PLUGIN_EGRESS_OPERATION_SCHEMA = 'shall.pluginEgressClassification.operation.v1';
export const PLUGIN_EGRESS_DESTINATION_SCHEMA = 'shall.pluginEgressClassification.destination.v1';

export const PLUGIN_EGRESS_CLASSIFICATIONS = Object.freeze(['local', 'remote', 'unknown']);
export const PLUGIN_EGRESS_DECISIONS = Object.freeze(['allow_local', 'require_remote_approval', 'quarantine_unknown']);
export const PLUGIN_EGRESS_EFFECTS = Object.freeze(['read_only', 'local_mutation', 'network', 'unknown']);

/** Existing egress outbound channel used for a plugin action's remote request. */
export const PLUGIN_EGRESS_CHANNEL = 'tool_call';

export const PLUGIN_EGRESS_CODES = Object.freeze({
  ALLOW_LOCAL_READ: 'allow_local_read',
  ALLOW_LOCAL_MUTATION: 'allow_local_mutation',
  REQUIRE_REMOTE_APPROVAL: 'require_remote_allowlist_and_approval',
  QUARANTINE_UNKNOWN_ACTION: 'quarantine_unknown_action',
  QUARANTINE_UNKNOWN_DESTINATION: 'quarantine_unknown_destination',
  QUARANTINE_AMBIGUOUS_ORIGIN: 'quarantine_ambiguous_origin',
  QUARANTINE_OPAQUE_URL: 'quarantine_opaque_url',
  QUARANTINE_MISSING_URL: 'quarantine_missing_url',
  QUARANTINE_INVALID_ARGUMENTS: 'quarantine_invalid_arguments',
  QUARANTINE_INVALID_METADATA: 'quarantine_invalid_metadata',
});

/** Local destination the existing plugin action gate already uses. */
export const LOCAL_PLUGIN_DESTINATION = Object.freeze({
  id: 'local:plugin',
  locality: 'local',
  providerId: 'local',
  region: 'local',
});

/**
 * Host-owned action profiles. Do not populate this table from plugin or request
 * input. `network` is one of:
 *   none        — arguments cannot reach the network (local fs / db / binary)
 *   loopback    — only a loopback http(s) URL, validated by the adapter
 *   url         — a URL argument decides (loopback/file local, external remote)
 *   unresolved  — the adapter may contact a network endpoint that is not in
 *                 the arguments (daemon / kubeconfig context); quarantine until
 *                 validated catalog metadata names the exact origin
 */
export const PLUGIN_ACTION_PROFILES = Object.freeze({
  'git.status': Object.freeze({ effect: 'read_only', network: 'none' }),
  'git.diff': Object.freeze({ effect: 'read_only', network: 'none' }),
  'sqlite.schema.read': Object.freeze({ effect: 'read_only', network: 'none' }),
  'ollama.runtime.discover': Object.freeze({ effect: 'read_only', network: 'loopback', urlArgument: 'baseUrl', defaultLoopback: true }),
  'ollama.models.list': Object.freeze({ effect: 'read_only', network: 'loopback', urlArgument: 'baseUrl', defaultLoopback: true }),
  'docker.engine.info': Object.freeze({ effect: 'read_only', network: 'unresolved' }),
  'docker.containers.list': Object.freeze({ effect: 'read_only', network: 'unresolved' }),
  'kubernetes.contexts.list': Object.freeze({ effect: 'read_only', network: 'none' }),
  'kubernetes.deployments.list': Object.freeze({ effect: 'read_only', network: 'unresolved' }),
  'blender.scene.inspect': Object.freeze({ effect: 'read_only', network: 'none' }),
  'playwright.run': Object.freeze({ effect: 'read_only', network: 'url', urlArgument: 'url', requiredUrlArgument: true }),
});

/** Thrown for a caller programming error (bad pluginId/actionId/input shape). */
export class PluginEgressClassificationError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'PluginEgressClassificationError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new PluginEgressClassificationError(`plugin_egress/${code}`, message, details);
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function stableStringify(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (type === 'undefined') return 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

// pluginId mirrors the adapter-contract slug (no dots) so `pluginId.actionId`
// keys cannot collide with another split of the same string.
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ACTION_ID_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

function actionPart(value, field) {
  const pattern = field === 'pluginId' ? PLUGIN_ID_RE : ACTION_ID_RE;
  if (typeof value !== 'string' || !pattern.test(value)) {
    fail(`invalid_${field}`, field === 'pluginId'
      ? 'pluginId must match [A-Za-z0-9][A-Za-z0-9_-]{0,63}'
      : 'actionId must match [A-Za-z][A-Za-z0-9._-]{0,63}');
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* URL / origin helpers                                                */
/* ------------------------------------------------------------------ */

function isLoopbackHostname(hostname) {
  let host = String(hostname ?? '').toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === 'localhost' || host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Classify a string as URL-like or not. Never throws.
 * Returns one of:
 *   { kind: 'not_url' }
 *   { kind: 'loopback' } / { kind: 'file_local' }
 *   { kind: 'remote', origin }
 *   { kind: 'opaque', reason }
 */
function analyzeUrlString(raw) {
  const trimmed = String(raw).trim();
  if (trimmed === '') return { kind: 'not_url' };
  // `C:\...`, `c:/...` are Windows drive paths, not URL schemes.
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return { kind: 'not_url' };
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return { kind: 'opaque', reason: 'unc_or_protocol_relative_path' };
  }
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return { kind: 'not_url' };
  let url;
  try { url = new URL(trimmed); } catch { return { kind: 'opaque', reason: 'invalid_url' }; }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    if (!url.hostname) return { kind: 'opaque', reason: 'url_without_host' };
    if (isLoopbackHostname(url.hostname)) return { kind: 'loopback' };
    return { kind: 'remote', origin: url.origin };
  }
  if (url.protocol === 'file:') {
    const host = url.hostname.toLowerCase();
    if (host === '' || host === 'localhost') return { kind: 'file_local' };
    return { kind: 'opaque', reason: 'file_url_non_local_host' };
  }
  return { kind: 'opaque', reason: `unsupported_scheme:${url.protocol.replace(/:$/, '')}` };
}

/**
 * Normalise an absolute http(s) URL to its exact origin (scheme + host + port).
 * Returns null for anything else (including wildcard hosts). Loopback origins
 * normalise here too; callers that build an egress destination must reject
 * them because loopback traffic stays local.
 */
export function normalizePluginOrigin(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 4096) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.hostname.includes('*')) return null;
  return url.origin;
}

/** Domain-separated SHA-256 of the exact origin (never the URL path or query). */
export function pluginEgressDestinationDigest(originValue) {
  const origin = normalizePluginOrigin(originValue);
  if (!origin) fail('invalid_origin', 'origin must be an absolute http(s) URL');
  if (isLoopbackHostname(new URL(origin).hostname)) {
    fail('invalid_origin', 'loopback origins stay local and have no remote destination');
  }
  return `sha256:${sha256Hex(`${PLUGIN_EGRESS_DESTINATION_SCHEMA}\n${origin}`)}`;
}

/**
 * Deterministic remote destination for ONE exact origin.
 * providerId: plugin_action:<pluginId>; region: origin-<sha16>; id: providerId:region.
 * The destination carries no URL, path or credential — only hashes.
 */
export function pluginEgressDestinationForOrigin(originValue, options = {}) {
  if (!isPlainObject(options)) fail('invalid_argument', 'options must be an object');
  for (const key of Object.keys(options)) {
    if (key !== 'pluginId') fail('invalid_argument', `unknown option "${key}"`);
  }
  const pluginId = actionPart(options.pluginId, 'pluginId');
  const origin = normalizePluginOrigin(originValue);
  if (!origin) fail('invalid_origin', 'origin must be an absolute http(s) URL');
  if (isLoopbackHostname(new URL(origin).hostname)) {
    fail('invalid_origin', 'loopback origins stay local and have no remote destination');
  }
  const destinationDigest = pluginEgressDestinationDigest(origin);
  const region = `origin-${destinationDigest.slice('sha256:'.length, 'sha256:'.length + 16)}`;
  const providerId = `plugin_action:${pluginId}`;
  return deepFreeze({ id: `${providerId}:${region}`, locality: 'remote', providerId, region });
}

/**
 * Exact-origin membership: the candidate URL's origin must equal one
 * normalised allowlist entry. No wildcard, suffix, subdomain or scheme
 * fallback and no path-prefix match. Malformed entries never match.
 */
export function isExactPluginOrigin(candidate, allowedOrigins) {
  const origin = normalizePluginOrigin(candidate);
  if (!origin || !Array.isArray(allowedOrigins)) return false;
  for (const entry of allowedOrigins) {
    if (typeof entry !== 'string') continue;
    let url;
    try { url = new URL(entry.trim()); } catch { continue; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    if (url.username || url.password || url.search || url.hash) continue;
    if (url.pathname !== '/' && url.pathname !== '') continue;
    if (!url.hostname || url.hostname.includes('*')) continue;
    if (url.origin === origin) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Redaction (secrets never enter the digest preimage or the result)   */
/* ------------------------------------------------------------------ */

const SECRET_NAME_RE = /(?:token|secret|password|passwd|passphrase|api[_-]?key|apikey|authorization|cookie|credential|private[_-]?key|signature)/i;
const SECRET_NAME_EXACT = new Set(['auth', 'key', 'code', 'sig', 'session', 'pwd', 'otp']);

function isSecretName(name) {
  const lower = String(name).toLowerCase();
  return SECRET_NAME_RE.test(lower) || SECRET_NAME_EXACT.has(lower);
}

const SECRET_SHAPES = Object.freeze([
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED:private_key]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED:aws_access_key]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, '[REDACTED:github_token]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED:api_key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED:jwt]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, '[REDACTED:bearer_token]'],
  [/\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s,;]{4,})/gi, '[REDACTED:assigned_secret]'],
]);

function redactSecretShapes(text) {
  let out = text;
  for (const [pattern, replacement] of SECRET_SHAPES) out = out.replace(pattern, replacement);
  return out;
}

function redactUrl(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { return '[REDACTED:url]'; }
  try {
    if (url.username) url.username = '';
    if (url.password) url.password = '';
    url.pathname = redactSecretShapes(url.pathname);
    const pairs = [];
    for (const [key, value] of url.searchParams.entries()) {
      pairs.push([key, isSecretName(key) ? '[REDACTED]' : redactSecretShapes(value)]);
    }
    url.search = '';
    for (const [key, value] of pairs) url.searchParams.append(key, value);
    if (url.hash && url.hash.length > 1) {
      const bare = url.hash.slice(1);
      if (bare.includes('=')) {
        const params = new URLSearchParams(bare);
        const entries = [...params.entries()];
        if (entries.some(([key]) => isSecretName(key))) {
          url.hash = '';
          for (const [key, value] of entries) {
            url.hash += `${url.hash ? '&' : '#'}${encodeURIComponent(key)}=${isSecretName(key) ? 'REDACTED' : encodeURIComponent(redactSecretShapes(value))}`;
          }
        } else {
          url.hash = `#${entries.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(redactSecretShapes(value))}`).join('&')}`;
        }
      } else if (/(?:token|secret|password|bearer)/i.test(bare)) {
        url.hash = '#[REDACTED]';
      } else {
        url.hash = `#${redactSecretShapes(bare)}`;
      }
    }
  } catch {
    return '[REDACTED:url]';
  }
  return url.href;
}

function sanitizeStringValue(text) {
  const analysis = analyzeUrlString(text);
  if (analysis.kind === 'remote' || analysis.kind === 'loopback' || analysis.kind === 'file_local') {
    return redactUrl(text);
  }
  if (analysis.kind === 'opaque') return '[REDACTED:opaque_url]';
  return sanitizeFreeText(text);
}

const EMBEDDED_URL_RE = /\b(?:https?|file):\/\/[^\s"'`<>]+/gi;

/**
 * Redact secret shapes in free text and credentials/secrets inside URLs
 * embedded in it, without letting the assigned-secret pattern swallow the
 * remainder of an already-redacted URL query.
 */
function sanitizeFreeText(text) {
  const pattern = new RegExp(EMBEDDED_URL_RE.source, 'gi');
  let out = '';
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    out += redactSecretShapes(text.slice(lastIndex, match.index));
    out += redactUrl(match[0]);
    lastIndex = match.index + match[0].length;
  }
  out += redactSecretShapes(text.slice(lastIndex));
  return out;
}

/** Scan free-text arguments for embedded http(s)/file URLs (defence in depth). */
function scanEmbeddedUrls(text, state) {
  for (const candidate of text.match(EMBEDDED_URL_RE) ?? []) {
    const verdict = analyzeUrlString(candidate);
    if (verdict.kind === 'remote') state.remoteOrigins.add(verdict.origin);
    else if (verdict.kind === 'loopback' || verdict.kind === 'file_local') state.hasLocalUrl = true;
    else if (verdict.kind === 'opaque') addOpaqueReason(state, verdict.reason);
  }
}

/* ------------------------------------------------------------------ */
/* Defensive argument walk                                             */
/* ------------------------------------------------------------------ */

const MAX_PARAM_DEPTH = 16;
const MAX_PARAM_NODES = 4000;

function addOpaqueReason(state, reason) {
  state.hasOpaque = true;
  if (!state.opaqueReasons.includes(reason)) state.opaqueReasons.push(reason);
}

function walkParams(value, depth, state, ancestors) {
  if (state.invalid) return null;
  if (depth > MAX_PARAM_DEPTH) { state.invalid = 'params_too_deep'; return null; }
  state.nodes += 1;
  if (state.nodes > MAX_PARAM_NODES) { state.invalid = 'params_too_large'; return null; }
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') {
    const analysis = analyzeUrlString(value);
    if (analysis.kind === 'remote') state.remoteOrigins.add(analysis.origin);
    else if (analysis.kind === 'loopback' || analysis.kind === 'file_local') state.hasLocalUrl = true;
    else if (analysis.kind === 'opaque') addOpaqueReason(state, analysis.reason);
    else scanEmbeddedUrls(value, state);
    return sanitizeStringValue(value);
  }
  if (type === 'number') {
    if (!Number.isFinite(value)) { state.invalid = 'non_finite_number'; return null; }
    return Object.is(value, -0) ? 0 : value;
  }
  if (type === 'boolean') return value;
  if (type === 'undefined') return undefined;
  if (type !== 'object') { state.invalid = `unsupported_${type}`; return null; }
  if (ancestors.has(value)) { state.invalid = 'circular_params'; return null; }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const out = [];
      for (let index = 0; index < value.length; index += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, String(index));
        if (!desc) { out.push(null); continue; }
        if (desc.get || desc.set) { state.invalid = 'accessor_params'; return null; }
        if (desc.value === undefined) { out.push(null); continue; }
        const next = walkParams(desc.value, depth + 1, state, ancestors);
        if (state.invalid) return null;
        out.push(next === undefined ? null : next);
      }
      return out;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) { state.invalid = 'non_plain_object_params'; return null; }
    const entries = [];
    for (const key of Object.keys(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc) continue;
      if (desc.get || desc.set) { state.invalid = 'accessor_params'; return null; }
      if (desc.value === undefined) continue;
      const next = walkParams(desc.value, depth + 1, state, ancestors);
      if (state.invalid) return null;
      entries.push([key, isSecretName(key) ? '[REDACTED]' : next]);
    }
    return Object.fromEntries(entries);
  } finally {
    ancestors.delete(value);
  }
}

function analyzeParams(rawParams) {
  const state = {
    nodes: 0,
    invalid: null,
    remoteOrigins: new Set(),
    hasLocalUrl: false,
    hasOpaque: false,
    opaqueReasons: [],
  };
  if (!isPlainObject(rawParams)) {
    return { ok: false, reason: 'params_must_be_a_plain_object', sanitized: null, remoteOrigins: new Set(), hasLocalUrl: false, hasOpaque: true, opaqueReasons: [] };
  }
  let sanitized;
  try {
    sanitized = walkParams(rawParams, 0, state, new WeakSet());
  } catch {
    return { ok: false, reason: 'params_unreadable', sanitized: null, remoteOrigins: state.remoteOrigins, hasLocalUrl: state.hasLocalUrl, hasOpaque: state.hasOpaque, opaqueReasons: state.opaqueReasons };
  }
  if (state.invalid) {
    return { ok: false, reason: state.invalid, sanitized: null, remoteOrigins: state.remoteOrigins, hasLocalUrl: state.hasLocalUrl, hasOpaque: state.hasOpaque, opaqueReasons: state.opaqueReasons };
  }
  return {
    ok: true,
    reason: null,
    sanitized,
    remoteOrigins: state.remoteOrigins,
    hasLocalUrl: state.hasLocalUrl,
    hasOpaque: state.hasOpaque,
    opaqueReasons: state.opaqueReasons,
  };
}

function readOwnStringArg(params, key) {
  if (!isPlainObject(params)) return undefined;
  const desc = Object.getOwnPropertyDescriptor(params, key);
  if (!desc || desc.get || desc.set) return undefined;
  return desc.value;
}

function inspectUrlArgument(profile, rawParams, analysis) {
  if (!profile || !profile.urlArgument) return;
  const raw = readOwnStringArg(rawParams, profile.urlArgument);
  if (raw === undefined || raw === null) {
    if (profile.requiredUrlArgument) addOpaqueReason(analysis, 'required_url_argument_missing');
    else if (profile.defaultLoopback) analysis.hasLocalUrl = true;
    return;
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    addOpaqueReason(analysis, 'url_argument_invalid');
    return;
  }
  const verdict = analyzeUrlString(raw);
  if (verdict.kind === 'remote') analysis.remoteOrigins.add(verdict.origin);
  else if (verdict.kind === 'loopback' || verdict.kind === 'file_local') analysis.hasLocalUrl = true;
  else addOpaqueReason(analysis, verdict.reason ?? 'url_argument_invalid');
}

/* ------------------------------------------------------------------ */
/* Validated catalog metadata                                          */
/* ------------------------------------------------------------------ */

const METADATA_KEYS = new Set(['pluginId', 'actionId', 'effect', 'network', 'origins']);
const METADATA_EFFECTS = Object.freeze(['read_only', 'local_mutation', 'unknown']);
const METADATA_NETWORKS = Object.freeze(['none', 'loopback', 'remote', 'unknown']);

function parseDeclaredOrigin(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  if (!url.hostname || url.hostname.includes('*')) return null;
  return url.origin;
}

function validateMetadata(metadata, pluginId, actionId) {
  if (metadata === undefined || metadata === null) return { ok: true, value: null, reason: null };
  if (!isPlainObject(metadata)) return { ok: false, value: null, reason: 'metadata_not_an_object' };
  for (const key of Object.keys(metadata)) {
    if (!METADATA_KEYS.has(key)) return { ok: false, value: null, reason: `unknown_metadata_field:${key}` };
  }
  if (metadata.pluginId !== undefined && metadata.pluginId !== pluginId) {
    return { ok: false, value: null, reason: 'metadata_plugin_mismatch' };
  }
  if (metadata.actionId !== undefined && metadata.actionId !== actionId) {
    return { ok: false, value: null, reason: 'metadata_action_mismatch' };
  }
  let effect;
  if (metadata.effect !== undefined) {
    if (!METADATA_EFFECTS.includes(metadata.effect)) return { ok: false, value: null, reason: 'invalid_metadata_effect' };
    effect = metadata.effect;
  }
  let network;
  if (metadata.network !== undefined) {
    if (!METADATA_NETWORKS.includes(metadata.network)) return { ok: false, value: null, reason: 'invalid_metadata_network' };
    network = metadata.network;
  }
  let origins = [];
  if (metadata.origins !== undefined) {
    if (!Array.isArray(metadata.origins) || metadata.origins.length === 0 || metadata.origins.length > 8) {
      return { ok: false, value: null, reason: 'invalid_metadata_origins' };
    }
    const seen = new Set();
    for (const entry of metadata.origins) {
      const parsed = parseDeclaredOrigin(entry);
      if (!parsed) return { ok: false, value: null, reason: 'invalid_metadata_origin' };
      seen.add(parsed);
    }
    origins = [...seen].sort();
  }
  return {
    ok: true,
    value: {
      ...(effect === undefined ? {} : { effect }),
      ...(network === undefined ? {} : { network }),
      origins,
    },
    reason: null,
  };
}

/* ------------------------------------------------------------------ */
/* Main classification                                                 */
/* ------------------------------------------------------------------ */

const INPUT_KEYS = new Set(['pluginId', 'actionId', 'params', 'args', 'metadata']);

/**
 * Classify one plugin action invocation. Pure and deterministic.
 *
 * input = { pluginId, actionId, params?, args?, metadata? }
 *   - params (alias args): request arguments for the action; anything that is
 *     not a JSON-like plain value fails closed to `unknown`;
 *   - metadata: optional HOST-OWNED descriptor, never plugin-manifest or
 *     request-body input:
 *       { pluginId?, actionId?, effect?: 'read_only'|'local_mutation'|'unknown',
 *         network?: 'none'|'loopback'|'remote'|'unknown', origins?: string[] }
 *     It is validated strictly (unknown keys / values / unsafe origins make
 *     the whole result `unknown`) and can never lower a built-in or
 *     argument-derived classification.
 *
 * Returns a deeply frozen descriptor:
 *   classification  'local' | 'remote' | 'unknown'
 *   decision        'allow_local' | 'require_remote_approval' | 'quarantine_unknown'
 *   effect          'read_only' | 'local_mutation' | 'network' | 'unknown'
 *   code            PLUGIN_EGRESS_CODES.*
 *   requiresPolicySideEffect  true for mutation/network/unknown (local reads still
 *                   keep the existing policy gate at the route)
 *   destination     LOCAL_PLUGIN_DESTINATION for local; one remote destination
 *                   for remote; null for unknown
 *   remoteDestinations / origin / origins / destinationDigest
 *   operationId / operationDigest  stable; digest preimage is the redacted
 *                   operation descriptor, so credentials never enter it
 *   egress          null unless remote: { required, channel, operationId,
 *                   operationDigest, destination, origin, destinationDigest,
 *                   content } — pass content + destination + channel to the
 *                   existing egress final gate
 *   redactedParams  password/secret-redacted view of params
 *
 * Throws PluginEgressClassificationError only for a malformed CALL (bad
 * pluginId/actionId, non-object input, unknown top-level field). Malformed
 * arguments or metadata return a quarantine classification, never a throw.
 */
export function classifyPluginAction(input) {
  if (!isPlainObject(input)) fail('invalid_input', 'input must be an object');
  for (const key of Object.keys(input)) {
    if (!INPUT_KEYS.has(key)) fail('invalid_input', `unknown input field "${key}"`);
  }
  const pluginId = actionPart(input.pluginId, 'pluginId');
  const actionId = actionPart(input.actionId, 'actionId');
  if (input.params !== undefined && input.args !== undefined) {
    fail('invalid_input', 'pass params or args, not both');
  }
  const rawParams = input.params !== undefined ? input.params : (input.args !== undefined ? input.args : {});
  const actionKey = `${pluginId}.${actionId}`;
  const profile = Object.prototype.hasOwnProperty.call(PLUGIN_ACTION_PROFILES, actionKey)
    ? PLUGIN_ACTION_PROFILES[actionKey]
    : null;
  const meta = validateMetadata(input.metadata, pluginId, actionId);
  const metadata = meta.ok ? meta.value : null;
  const analysis = analyzeParams(rawParams);
  if (analysis.ok) inspectUrlArgument(profile, rawParams, analysis);

  const CODES = PLUGIN_EGRESS_CODES;
  let classification = 'unknown';
  let effect = 'unknown';
  let unknownCode = null;
  let unknownReason = null;

  if (!meta.ok) { unknownCode = CODES.QUARANTINE_INVALID_METADATA; unknownReason = meta.reason; }
  else if (!analysis.ok) { unknownCode = CODES.QUARANTINE_INVALID_ARGUMENTS; unknownReason = analysis.reason; }
  else if (!profile && (!metadata || metadata.effect === undefined || metadata.network === undefined)) {
    unknownCode = CODES.QUARANTINE_UNKNOWN_ACTION;
    unknownReason = 'no_builtin_profile_and_no_complete_catalog_metadata';
  } else if (metadata && metadata.effect === 'unknown') {
    unknownCode = CODES.QUARANTINE_UNKNOWN_DESTINATION;
    unknownReason = 'metadata_declares_unknown_effect';
  } else if (metadata && metadata.network === 'unknown') {
    unknownCode = CODES.QUARANTINE_UNKNOWN_DESTINATION;
    unknownReason = 'metadata_declares_unknown_network';
  } else if (analysis.hasOpaque) {
    unknownCode = analysis.opaqueReasons.includes('required_url_argument_missing')
      ? CODES.QUARANTINE_MISSING_URL
      : CODES.QUARANTINE_OPAQUE_URL;
    unknownReason = analysis.opaqueReasons[0] ?? 'opaque_argument';
  }

  if (analysis.ok && metadata && metadata.origins.length > 0) {
    for (const origin of metadata.origins) {
      if (isLoopbackHostname(new URL(origin).hostname)) analysis.hasLocalUrl = true;
      else analysis.remoteOrigins.add(origin);
    }
  }

  const remoteOrigins = analysis.ok ? [...new Set(analysis.remoteOrigins)].sort() : [];
  const profileNetwork = profile?.network ?? null;

  if (!unknownCode) {
    if (remoteOrigins.length > 1) {
      unknownCode = CODES.QUARANTINE_AMBIGUOUS_ORIGIN;
      unknownReason = 'more_than_one_remote_origin_in_arguments_or_metadata';
    } else if (remoteOrigins.length === 1) {
      classification = 'remote';
      effect = 'network';
    } else if (metadata?.network === 'remote') {
      unknownCode = CODES.QUARANTINE_UNKNOWN_DESTINATION;
      unknownReason = 'metadata_declares_remote_without_an_exact_origin';
    } else if (profileNetwork === 'unresolved') {
      unknownCode = CODES.QUARANTINE_UNKNOWN_DESTINATION;
      unknownReason = 'network_endpoint_is_not_derivable_from_arguments';
    } else if (profileNetwork === 'url' && !analysis.hasLocalUrl) {
      unknownCode = CODES.QUARANTINE_UNKNOWN_DESTINATION;
      unknownReason = 'url_argument_did_not_resolve_to_a_local_or_remote_origin';
    } else if (profileNetwork === 'url' || profileNetwork === 'loopback' || profileNetwork === 'none') {
      classification = 'local';
    } else if (analysis.hasLocalUrl || metadata?.network === 'loopback' || metadata?.network === 'none') {
      classification = 'local';
    } else {
      unknownCode = CODES.QUARANTINE_UNKNOWN_DESTINATION;
      unknownReason = 'network_classification_unresolved';
    }
  }

  if (!unknownCode && classification === 'local') {
    const baseEffect = metadata?.effect === 'local_mutation'
      ? 'local_mutation'
      : (profile?.effect ?? metadata?.effect ?? 'read_only');
    effect = baseEffect === 'local_mutation' ? 'local_mutation' : 'read_only';
  }
  if (unknownCode) {
    classification = 'unknown';
    effect = 'unknown';
  }

  const mutating = effect === 'local_mutation'
    || (classification !== 'unknown' && (metadata?.effect === 'local_mutation' || profile?.effect === 'local_mutation'));
  const decision = classification === 'local'
    ? 'allow_local'
    : (classification === 'remote' ? 'require_remote_approval' : 'quarantine_unknown');
  const code = unknownCode
    ?? (classification === 'remote'
      ? CODES.REQUIRE_REMOTE_APPROVAL
      : (effect === 'local_mutation' ? CODES.ALLOW_LOCAL_MUTATION : CODES.ALLOW_LOCAL_READ));

  const origin = classification === 'remote' ? remoteOrigins[0] : null;
  const remoteDestination = origin ? pluginEgressDestinationForOrigin(origin, { pluginId }) : null;
  const destinationDigest = origin ? pluginEgressDestinationDigest(origin) : null;
  const destination = classification === 'local'
    ? LOCAL_PLUGIN_DESTINATION
    : (classification === 'remote' ? remoteDestination : null);
  const remoteDestinations = remoteDestination ? Object.freeze([remoteDestination]) : Object.freeze([]);
  const origins = origin ? Object.freeze([origin]) : Object.freeze([]);

  const digestPayload = {
    schema: PLUGIN_EGRESS_OPERATION_SCHEMA,
    pluginId,
    actionId,
    classification,
    effect,
    origins: origin ? [origin] : [],
    params: analysis.ok ? analysis.sanitized : null,
  };
  const content = stableStringify(digestPayload);
  const operationDigest = `sha256:${sha256Hex(content)}`;
  const operationId = `plugin-action:${pluginId}.${actionId}:${operationDigest.slice('sha256:'.length, 'sha256:'.length + 16)}`;

  const egress = classification === 'remote'
    ? deepFreeze({
      required: true,
      channel: PLUGIN_EGRESS_CHANNEL,
      operationId,
      operationDigest,
      destination: remoteDestination,
      origin,
      destinationDigest,
      content,
    })
    : null;

  const reasons = [];
  if (unknownReason) reasons.push(unknownReason);
  if (profile) reasons.push(`builtin_profile:${actionKey}`);
  if (metadata) reasons.push('validated_catalog_metadata');
  if (metadata && metadata.origins.length > 0) reasons.push('catalog_metadata_origins');
  if (classification === 'remote') reasons.push('exact_origin_requires_allowlist_and_approval');
  if (effect === 'local_mutation') reasons.push('local_mutation_requires_policy_side_effect');

  return deepFreeze({
    schema: PLUGIN_EGRESS_SCHEMA,
    pluginId,
    actionId,
    actionKey,
    classification,
    decision,
    code,
    effect,
    mutating,
    requiresPolicySideEffect: effect !== 'read_only',
    channel: classification === 'remote' ? PLUGIN_EGRESS_CHANNEL : null,
    localDestination: LOCAL_PLUGIN_DESTINATION,
    destination,
    remoteDestinations,
    origin,
    origins,
    destinationDigest,
    operationId,
    operationDigest,
    egress,
    redactedParams: analysis.ok ? analysis.sanitized : null,
    reasons: Object.freeze(reasons),
  });
}

// Shall Control Center — V10 P1-06 / SW-408: pure canonical plugin connection-state derivation.
//
// This module is the shared contract the plugin Health Center (v3-client) and
// the Plugin Health evaluator can both use to turn ONE persisted OAuth
// connection record into ONE honest state. It is deliberately dependency-free:
// no I/O, no clock read, no environment, no filesystem, no network. `now` is
// always an explicit input. Calling it with the same inputs returns byte-wise
// identical output and never mutates the record.
//
// Honesty rules enforced here (and why they are stricter than the legacy
// v3-client helper `pluginHealthConnectionExpired`):
// - Revoked markers win over everything, including a valid identity, a future
//   expiry timestamp and other expired/reconnect markers.
// - Expired markers (credentialState 'expired', expired status, expired error
//   codes, or an explicit expiry at/before `now`) never yield Verified.
// - The expiry boundary is inclusive: `now >= expiry` is Expired.
// - Expiry is judged only against an explicit `now`. Without `now` an explicit
//   expiry is Unknown (never Verified). Invalid expiry text is Unknown.
// - An active connection with NO usable expiry evidence is Unknown, not a
//   permanent credential: absence of an expiry is not proof of perpetual
//   validity. Unknown is provisional and MUST be re-derived when facts arrive.
// - Identity-verified without an explicit `identityVerified === true` proof is
//   not Verified. A connected account alone is Available, never Verified.
// - The result copies NO raw record text. `reason`/`label`/`detail`/`remedy`
//   are static strings selected by allow-listed marker comparisons; timestamps
//   are parsed and re-serialised to ISO. Account, token, config and error text
//   can therefore never reach the result.
//
// Input contract:
//   record  — one persisted connection record, all fields optional:
//             { status, credentialState, credentialExpiresAt, expiresAt,
//               credentials: { expiresAt }, credential: { expiresAt },
//               expiresIn, credentialIssuedAt, issuedAt, lastRefreshedAt,
//               identityVerified, identityVerifiedAt, verifiedAt,
//               lastCheckedAt, revoked, revokedAt, errorCode, needsReconnect,
//               credentialPresent, missingScopes, requestedScopes, grantedScopes,
//               providerConfigured|configured }
//   options — { now?: Date | epoch-ms | ISO string }
//             `now` is required whenever the record carries an expiry. An
//             invalid supplied `now` throws TypeError (same as evaluatePluginHealth).
//
// State ids (all nine are reachable):
//   verified          — connected, identity verified, credential present and
//                       not expired, expiry in the future at explicit now.
//   expired           — credential expiry passed, or an expired marker.
//   revoked           — any revocation marker (highest precedence).
//   reauth_required   — needsReconnect / reconnect-required / missing or removed
//                       credential: the stored credential cannot be used as-is.
//   limited           — connected but a partial grant / limited status.
//   available         — connected with a valid future credential but identity
//                       not verified, OR a configured provider flow with no
//                       active account (reasons differ).
//   config_required   — provider/connection reports missing configuration.
//   unavailable       — connection/provider reports it is not available.
//   unknown           — missing/malformed/unrecognised record, missing/invalid/
//                       unanchored expiry, or an expiry without an explicit now.
//
// `canReconnect` means: the canonical remedy is a user-driven reconnect /
// fresh authorization that MAY restore a usable credential. It does not mean
// the provider will succeed, and it is never a claim that a token is valid.
// Revoked → true because a fresh authorization is the only remedy; a revoked
// credential itself is never restored or shown as verified.

export const PLUGIN_CONNECTION_STATE_SCHEMA_VERSION = 1;
export const PLUGIN_CONNECTION_STATE_KIND = 'shall.plugin-connection-state';

export const PLUGIN_CONNECTION_STATE_IDS = Object.freeze([
  'verified',
  'expired',
  'revoked',
  'reauth_required',
  'limited',
  'available',
  'config_required',
  'unavailable',
  'unknown',
]);

export const PLUGIN_CONNECTION_STATE_LABELS = Object.freeze({
  verified: 'Verified',
  expired: 'Authentication Expired',
  revoked: 'Access Revoked',
  reauth_required: 'Reauthentication Required',
  limited: 'Limited Access',
  available: 'Available',
  config_required: 'Configuration Required',
  unavailable: 'Unavailable',
  unknown: 'Unknown',
});

// Same remedy vocabulary as PLUGIN_HEALTH_REMEDY_KINDS in pluginHealth.js.
export const PLUGIN_CONNECTION_STATE_REMEDIES = Object.freeze({
  verified: 'none',
  expired: 'reconnect',
  revoked: 'reconnect',
  reauth_required: 'reconnect',
  limited: 'permission',
  available: 'connect',
  config_required: 'configure',
  unavailable: 'configure',
  unknown: 'recheck',
});

// ---------------------------------------------------------------------------
// Small deterministic helpers (no I/O, no clock)
// ---------------------------------------------------------------------------

const MAX_DATE_MS = 8.64e15;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function epochMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isoFromMs(ms) {
  if (ms === null || !Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) return null;
  return new Date(ms).toISOString();
}

function optionalIso(...values) {
  for (const value of values) {
    const ms = epochMs(value);
    if (ms !== null) return isoFromMs(ms);
  }
  return null;
}

/** Lowercase, trim, unify separators. Never echoed back. */
function textKey(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/[\u00b7_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function codeReason(errorKey) {
  return `credential_error_${errorKey.replace(/ /g, '_')}`;
}

// Marker sets mirror the canonical evaluator (pluginHealth.connectionFacts):
// - revoked: revoked:true | status 'revoked' | credentialState 'revoked' |
//            errorCode 'credential_revoked' | revokedAt present (new)
// - reconnect: needsReconnect:true | status 'reconnect required' |
//              errorCode 'reconnect_required' (new status aliases accepted)
// - bad credential: credentialState expired|missing|removed |
//              errorCode in RECONNECT_ERROR_CODES | credentialPresent === false
// - limited: status 'limited' / 'connected · limited' | missingScopes/derived
//              partial grant
// - provider flow: providerConfigured true → available, false → config_required
const REVOKED_STATUS_KEYS = new Set([
  'revoked', 'access revoked', 'credential revoked', 'authorization revoked', 'grant revoked',
]);
const REVOKED_CREDENTIAL_STATES = new Set(['revoked']);
const REVOKED_ERROR_CODES = new Set(['credential revoked']);

const REAUTH_STATUS_KEYS = new Set([
  'reconnect required', 'reauthentication required', 'reauth required',
  'reauthorization required', 're authorization required', 'authorization required',
]);
const REAUTH_CREDENTIAL_STATES = new Set(['missing', 'removed']);
const REAUTH_ERROR_CODES = new Set([
  'credential missing', 'reconnect required', 'refresh failed', 'invalid grant', 'unauthorized',
]);

const EXPIRED_STATUS_KEYS = new Set([
  'expired', 'authentication expired', 'credential expired', 'token expired',
]);
const EXPIRED_CREDENTIAL_STATES = new Set(['expired']);
const EXPIRED_ERROR_CODES = new Set(['credential expired', 'token expired']);

const LIMITED_STATUS_KEYS = new Set(['connected limited', 'limited', 'limited access']);
const CONNECTED_STATUS_KEYS = new Set(['connected']);

const CONFIG_STATUS_KEYS = new Set([
  'configuration required', 'config required', 'not configured', 'unconfigured',
]);
const UNAVAILABLE_STATUS_KEYS = new Set([
  'unavailable', 'not available', 'blocked', 'not implemented', 'unsupported',
  'not supported', 'service unavailable', 'provider unavailable',
]);

function providerConfiguredFact(record, options) {
  for (const value of [
    record?.providerConfigured,
    record?.configured,
    options.providerConfigured,
    options.configured,
  ]) {
    if (typeof value === 'boolean') return value;
  }
  return null;
}

function identityVerifiedFact(record) {
  if (record.identityVerified === false) return false;
  if (record.identityVerified === true) return true;
  // SW-408 record shape: a valid `verifiedAt` is the verification evidence.
  return epochMs(record.verifiedAt) !== null || epochMs(record.identityVerifiedAt) !== null;
}

/**
 * Expiry facts are computed for every record (even terminal revoked markers)
 * so callers can still show the timestamp/status honestly.
 * status: valid | expired | missing | invalid | unanchored | unchecked
 */
function expiryFacts(record, nowMs) {
  const raw = record.credentialExpiresAt ?? record.expiresAt
    ?? (isRecord(record.credentials) ? record.credentials.expiresAt : undefined)
    ?? (isRecord(record.credential) ? record.credential.expiresAt : undefined);
  const present = raw !== undefined && raw !== null && raw !== '';
  if (present) {
    const ms = epochMs(raw);
    if (ms === null) return { status: 'invalid', expiresAt: null };
    const expiresAt = isoFromMs(ms);
    if (expiresAt === null) return { status: 'invalid', expiresAt: null };
    if (nowMs === null) return { status: 'unchecked', expiresAt };
    return { status: nowMs >= ms ? 'expired' : 'valid', expiresAt };
  }

  const hasExpiresIn = record.expiresIn !== undefined && record.expiresIn !== null && record.expiresIn !== '';
  if (hasExpiresIn) {
    const seconds = typeof record.expiresIn === 'number' ? record.expiresIn : Number(record.expiresIn);
    if (!Number.isFinite(seconds) || seconds < 0) return { status: 'invalid', expiresAt: null };
    // expiresIn is a DURATION, not an absolute expiry. Anchor it to the moment
    // the credential was issued/verified; never to "now" (that would slide the
    // expiry forward on every call and make a finite credential permanent).
    let anchorMs = null;
    for (const value of [record.credentialIssuedAt, record.issuedAt, record.verifiedAt, record.lastRefreshedAt, record.identityVerifiedAt]) {
      anchorMs = epochMs(value);
      if (anchorMs !== null) break;
    }
    if (anchorMs === null && seconds === 0) {
      // A zero-lifetime credential is already expired at any real now, even
      // without an anchor. No real timestamp can be reported.
      if (nowMs === null) return { status: 'unchecked', expiresAt: null };
      return { status: 'expired', expiresAt: null };
    }
    if (anchorMs === null) return { status: 'unanchored', expiresAt: null };
    const expiryMs = anchorMs + Math.floor(seconds * 1000);
    const expiresAt = isoFromMs(expiryMs);
    if (expiresAt === null) return { status: 'invalid', expiresAt: null };
    if (nowMs === null) return { status: 'unchecked', expiresAt };
    return { status: nowMs >= expiryMs ? 'expired' : 'valid', expiresAt };
  }

  return { status: 'missing', expiresAt: null };
}

/** Union of explicit missingScopes and (requestedScopes − grantedScopes), like pluginHealth. */
function missingScopeCount(record) {
  const missing = new Set();
  if (Array.isArray(record.missingScopes)) {
    for (const scope of record.missingScopes) {
      if (typeof scope !== 'string') continue;
      const s = scope.trim();
      if (s) missing.add(s);
    }
  }
  if (Array.isArray(record.requestedScopes) && Array.isArray(record.grantedScopes)) {
    const granted = new Set(record.grantedScopes.filter((s) => typeof s === 'string').map((s) => s.trim()));
    for (const scope of record.requestedScopes) {
      if (typeof scope !== 'string') continue;
      const s = scope.trim();
      if (s && !granted.has(s)) missing.add(s);
    }
  }
  return missing.size;
}

// ---------------------------------------------------------------------------
// Public derivation
// ---------------------------------------------------------------------------

/**
 * Derive the canonical state for ONE persisted plugin connection record.
 *
 * @param {object|null|undefined} record persisted connection record (never mutated)
 * @param {{ now?: string|number|Date, providerConfigured?: boolean, configured?: boolean }} [options]
 * @returns {{
 *   state: string, label: string, reason: string, detail: string,
 *   canReconnect: boolean, remedy: string, provisional: boolean,
 *   revoked: boolean, expiresAt: string|null, expiryStatus: string,
 *   evaluatedAt: string|null, verifiedAt: string|null, lastCheckedAt: string|null
 * }}
 */
export function derivePluginConnectionState(record, options = {}) {
  if (options === null || options === undefined) options = {};
  if (!isRecord(options)) throw new TypeError('derivePluginConnectionState options must be an object');

  let nowMs = null;
  let evaluatedAt = null;
  if (options.now !== undefined && options.now !== null) {
    nowMs = epochMs(options.now);
    if (nowMs === null) throw new TypeError('options.now must be a valid date/time, epoch milliseconds or Date');
    evaluatedAt = isoFromMs(nowMs);
  }

  const validRecord = isRecord(record);
  const safeRecord = validRecord ? record : {};
  const configured = providerConfiguredFact(safeRecord, options);
  const statusKey = textKey(safeRecord.status);
  const credentialStateKey = textKey(safeRecord.credentialState);
  const errorCodeKey = textKey(safeRecord.errorCode);

  const exp = expiryFacts(safeRecord, nowMs);
  const base = {
    revoked: false,
    expiresAt: exp.expiresAt,
    expiryStatus: exp.status,
    evaluatedAt,
    verifiedAt: optionalIso(safeRecord.verifiedAt, safeRecord.identityVerifiedAt),
    lastCheckedAt: optionalIso(safeRecord.lastCheckedAt, safeRecord.checkedAt),
  };

  const emit = (state, reason, detail, canReconnect, remedy = PLUGIN_CONNECTION_STATE_REMEDIES[state], extra = {}) => ({
    state,
    label: PLUGIN_CONNECTION_STATE_LABELS[state],
    reason,
    detail,
    canReconnect,
    remedy,
    provisional: state === 'unknown',
    ...base,
    ...extra,
  });

  // No record at all, or a non-object: only an explicit provider configuration
  // fact can decide the state. Missing data is never Available.
  if (!validRecord) {
    if (configured === true) {
      return emit('available', 'provider_configured_no_account',
        'Available — the provider connection flow is configured, but no account is connected yet.',
        false, 'connect');
    }
    if (configured === false) {
      return emit('config_required', 'provider_not_configured',
        'Configuration Required — the provider is not configured in this runtime.',
        false, 'configure');
    }
    if (record === null || record === undefined) {
      return emit('unknown', 'connection_record_missing',
        'Unknown — no connection record was supplied; missing data is never shown as Available.', false, 'recheck');
    }
    return emit('unknown', 'connection_record_invalid',
      'Unknown — the connection record was not an object.', false, 'recheck');
  }

  // 1) Revocation wins over every other marker (checked before disconnected:
  //    a revoked record is revoked regardless of any other status field).
  const revoked = safeRecord.revoked === true
    || (safeRecord.revokedAt !== undefined && safeRecord.revokedAt !== null && safeRecord.revokedAt !== '')
    || REVOKED_STATUS_KEYS.has(statusKey)
    || REVOKED_CREDENTIAL_STATES.has(credentialStateKey)
    || REVOKED_ERROR_CODES.has(errorCodeKey);
  if (revoked) {
    return emit('revoked', 'credential_revoked',
      'Access Revoked — the credential or authorization was revoked and cannot be used. Reconnect to authorize the account again; a revoked credential is never shown as Verified.',
      true, 'reconnect', { revoked: true });
  }

  // A disconnected record is not an active connection. The provider configuration
  // fact decides Available / Configuration Required; without it the state stays
  // Unknown (pluginHealth never treats disconnected records as connected).
  if (statusKey === 'disconnected') {
    if (configured === true) {
      return emit('available', 'provider_configured_no_account',
        'Available — the provider connection flow is configured, but no account is connected yet.',
        false, 'connect');
    }
    if (configured === false) {
      return emit('config_required', 'provider_not_configured',
        'Configuration Required — the provider is not configured in this runtime.',
        false, 'configure');
    }
    return emit('unknown', 'no_active_connection',
      'Unknown — the connection is disconnected and no provider configuration fact was supplied.', false, 'recheck');
  }

  // 2) Explicit reconnection requirement (pluginHealth precedence: needsReconnect
  //    before bad-credential markers, so status 'Reconnect required' with an
  //    expired credentialState is reauth_required, not Verified).
  if (safeRecord.needsReconnect === true || REAUTH_STATUS_KEYS.has(statusKey)
    || errorCodeKey === 'reconnect required') {
    return emit('reauth_required', 'reconnect_required',
      'Reauthentication Required — the connection requires reconnection before the credential can be used.',
      true, 'reconnect');
  }

  // 3) Bad-credential markers (pluginHealth RECONNECT_ERROR_CODES + credential
  //    state + credentialPresent:false). Split into expired vs reauth required.
  if (EXPIRED_CREDENTIAL_STATES.has(credentialStateKey)) {
    return emit('expired', `credential_state_${credentialStateKey}`,
      'Authentication Expired — the stored credential is marked expired.', true, 'reconnect');
  }
  if (REAUTH_CREDENTIAL_STATES.has(credentialStateKey)) {
    return emit('reauth_required', `credential_state_${credentialStateKey}`,
      `Reauthentication Required — the stored credential is ${credentialStateKey}.`, true, 'reconnect');
  }
  if (EXPIRED_ERROR_CODES.has(errorCodeKey)) {
    return emit('expired', codeReason(errorCodeKey),
      'Authentication Expired — the connection reports a credential error that requires reconnection.', true, 'reconnect');
  }
  if (REAUTH_ERROR_CODES.has(errorCodeKey)) {
    return emit('reauth_required', codeReason(errorCodeKey),
      'Reauthentication Required — the connection reports a credential error that requires reconnection.', true, 'reconnect');
  }
  if (safeRecord.credentialPresent === false) {
    return emit('reauth_required', 'credential_missing',
      'Reauthentication Required — no stored credential is present for this connection.', true, 'reconnect');
  }
  if (EXPIRED_STATUS_KEYS.has(statusKey)) {
    return emit('expired', 'connection_status_expired',
      'Authentication Expired — the connection reports an expired credential.', true, 'reconnect');
  }

  // 4) Explicit non-credential states reported by the record/provider.
  if (CONFIG_STATUS_KEYS.has(statusKey)) {
    return emit('config_required', 'connection_status_configuration_required',
      'Configuration Required — the connection reports missing configuration.', false, 'configure');
  }
  if (UNAVAILABLE_STATUS_KEYS.has(statusKey)) {
    return emit('unavailable', 'connection_status_unavailable',
      'Unavailable — the connection reports that this integration is not available.', false, 'configure');
  }

  if (!statusKey) {
    // A record without a connection status is not an active connection; honour
    // an explicit provider configuration fact, otherwise stay Unknown.
    if (configured === true) {
      return emit('available', 'provider_configured_no_account',
        'Available — the provider connection flow is configured, but no account is connected yet.',
        false, 'connect');
    }
    if (configured === false) {
      return emit('config_required', 'provider_not_configured',
        'Configuration Required — the provider is not configured in this runtime.',
        false, 'configure');
    }
    return emit('unknown', 'connection_status_missing',
      'Unknown — the connection record has no status; account state cannot be determined.', false, 'recheck');
  }

  const activeStatus = CONNECTED_STATUS_KEYS.has(statusKey) || LIMITED_STATUS_KEYS.has(statusKey);
  if (!activeStatus) {
    return emit('unknown', 'connection_status_unrecognized',
      'Unknown — the connection record has an unrecognized status; account state cannot be determined.', false, 'recheck');
  }

  // 5) Expiry gate (inclusive boundary, explicit now required, missing expiry is
  //    Unknown — never a permanent credential, never Verified).
  if (exp.status === 'invalid') {
    return emit('unknown', 'credential_expiry_invalid',
      'Unknown — the credential expiry value could not be read.', false, 'recheck');
  }
  if (exp.status === 'unanchored') {
    return emit('unknown', 'credential_expiry_unanchored',
      'Unknown — expiresIn was reported without a timestamp to anchor it; it cannot be treated as a permanent credential lifetime.',
      false, 'recheck');
  }
  if (exp.status === 'missing') {
    return emit('unknown', 'credential_expiry_missing',
      'Unknown — an active connection has no reported credential expiry, so current validity cannot be confirmed. This is not a permanent state; re-evaluate when expiry information is available.',
      false, 'recheck');
  }
  if (exp.status === 'unchecked') {
    return emit('unknown', 'clock_required_for_expiry',
      'Unknown — the credential has an expiry timestamp and must be evaluated against an explicit now.',
      false, 'recheck');
  }
  if (exp.status === 'expired') {
    return emit('expired', 'credential_expired',
      'Authentication Expired — the credential expiry time has passed.', true, 'reconnect');
  }

  // 6) Future expiry confirmed at explicit now. Partial grant beats Verified.
  const missingScopes = missingScopeCount(safeRecord);
  if (LIMITED_STATUS_KEYS.has(statusKey) || missingScopes > 0) {
    if (missingScopes > 0) {
      return emit('limited', 'missing_scopes',
        `Limited Access — ${missingScopes} requested scope${missingScopes === 1 ? ' was' : 's were'} not granted.`,
        true, 'permission');
    }
    return emit('limited', 'limited_grant',
      'Limited Access — the connection reports a partial grant.', true, 'permission');
  }

  // 7) Identity verification is the only path to Verified.
  if (identityVerifiedFact(safeRecord)) {
    return emit('verified', 'identity_verified',
      'Verified — the OAuth account identity is verified, the credential is present and its expiry is in the future. This is an identity fact, not live capability verification.',
      false, 'none');
  }
  return emit('available', 'identity_not_verified',
    'Available — a connection record exists with a currently valid credential, but account identity verification was not confirmed.',
    true, 'connect');
}

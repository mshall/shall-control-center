// V6.4 §4 — Google OIDC identity core: pure, dependency-free building blocks.
//
// Scope of this module:
//   * authorization-code + PKCE S256 request generation and callback parsing
//   * single-use, expiring authorization attempts with cancellation and
//     browser-binding checks (late/foreign callbacks are refused)
//   * allowlisted local return targets (no open redirects)
//   * Google authorization URL builder: openid email profile only, no offline
//   * server-side ID-token verifier interface: the caller injects the
//     cryptographic signature check (Google JWKS / RS256); this module enforces
//     issuer, audience, azp, expiry/nbf, nonce, and the stable `sub` identity
//   * verified-email profile update semantics; email is never an identity key
//   * in-memory session store: hashed tokens only (no plaintext stored),
//     rotation, idle + absolute TTL, lock, sign-out-everywhere, fresh re-auth,
//     and named, isolated channels
//
// No network I/O and no configuration/secrets are read here. The only HTTP
// server code is the explicitly TEST-ONLY loopback identity provider at the
// bottom of this file; runtime/release code must never import or start it.

import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
import { createServer } from 'node:http';

export class AuthIdentityError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'AuthIdentityError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new AuthIdentityError(code, message, details);
};
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteTime = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const b64url = (value) => Buffer.from(value).toString('base64url');
const sha256b64url = (text) => createHash('sha256').update(text, 'utf8').digest('base64url');
const sha256hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Constant-time string comparison that does not branch on content. */
export function timingSafeEqualStrings(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
    return false;
  }
  return timingSafeEqual(a, b);
}

export const GOOGLE_OIDC = Object.freeze({
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
  issuers: Object.freeze(['accounts.google.com', 'https://accounts.google.com']),
  scopes: Object.freeze(['openid', 'email', 'profile']),
  responseType: 'code',
  pkceMethod: 'S256',
});

/**
 * Canonical channel isolation names. Sessions are issued for exactly one
 * channel and `authenticate` refuses any other channel. These names are the
 * only names accepted by session/attempt stores.
 */
export const AUTH_CHANNELS = Object.freeze({
  WEB: 'web',
  DESKTOP: 'desktop',
  MOBILE: 'mobile',
  CLI: 'cli',
  RELAY: 'relay',
});
const CHANNEL_NAMES = Object.freeze(Object.values(AUTH_CHANNELS));

export const AUTH_DEFAULTS = Object.freeze({
  attemptTtlMs: 10 * 60 * 1000,
  attemptRetentionMs: 60 * 60 * 1000,
  sessionIdleTtlMs: 30 * 60 * 1000,
  sessionAbsoluteTtlMs: 12 * 60 * 60 * 1000,
  reAuthWindowMs: 5 * 60 * 1000,
  tokenBytes: 32,
  clockSkewMs: 0,
});

const GOOGLE_CLIENT_ID_RE = /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
const SUBJECT_RE = /^[A-Za-z0-9._-]{1,255}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

function assertPositiveMs(name, value) {
  if (!isFiniteTime(value) || value <= 0) fail('invalid_config', `${name} must be a positive number of milliseconds`);
  return value;
}

function assertClock(value) {
  if (!isFiniteTime(value)) fail('invalid_clock', 'now must be a finite epoch-millisecond number');
  return value;
}

function assertChannel(channel, allowed = CHANNEL_NAMES) {
  if (typeof channel !== 'string' || !allowed.includes(channel)) {
    fail('invalid_channel', `channel must be one of: ${allowed.join(', ')}`);
  }
  return channel;
}

/** Google OAuth client IDs always end in .apps.googleusercontent.com. */
export function assertGoogleClientId(clientId) {
  if (typeof clientId !== 'string' || clientId.length > 256 || !GOOGLE_CLIENT_ID_RE.test(clientId)) {
    fail('invalid_client_id', 'clientId must be a Google OAuth client ID ending in .apps.googleusercontent.com');
  }
  return clientId;
}

function isLoopbackHostname(hostname) {
  const host = String(hostname).toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function assertGoogleRedirectUri(redirectUri) {
  if (typeof redirectUri !== 'string' || redirectUri.length === 0 || redirectUri.length > 2048) {
    fail('invalid_redirect_uri', 'redirectUri must be an absolute URL');
  }
  let url;
  try {
    url = new URL(redirectUri);
  } catch {
    fail('invalid_redirect_uri', 'redirectUri must be an absolute URL');
  }
  if (url.username || url.password) fail('invalid_redirect_uri', 'redirectUri must not contain credentials');
  if (redirectUri.includes('#') || url.hash) fail('invalid_redirect_uri', 'redirectUri must not contain a fragment');
  const loopbackHttp = url.protocol === 'http:' && isLoopbackHostname(url.hostname);
  if (url.protocol !== 'https:' && !loopbackHttp) {
    fail('invalid_redirect_uri', 'redirectUri must be https, or http on a loopback host');
  }
  return url;
}

function assertOpaque(value, name, { minLength = 16, maxLength = 512 } = {}) {
  if (
    typeof value !== 'string' ||
    value.length < minLength ||
    value.length > maxLength ||
    /[\s\u0000-\u001f\u007f]/.test(value)
  ) {
    fail(`invalid_${name}`, `${name} must be ${minLength}-${maxLength} opaque characters`);
  }
  return value;
}

function assertGoogleScopes(scopes) {
  if (!Array.isArray(scopes)) fail('scope_not_allowed', 'scopes must be an array');
  const set = new Set(scopes);
  if (set.has('offline_access')) {
    fail('offline_access_not_allowed', 'offline access is not supported; request only openid email profile');
  }
  if (
    scopes.length !== GOOGLE_OIDC.scopes.length ||
    set.size !== GOOGLE_OIDC.scopes.length ||
    !GOOGLE_OIDC.scopes.every((scope) => set.has(scope))
  ) {
    fail('scope_not_allowed', 'scopes must be exactly openid email profile');
  }
  return [...GOOGLE_OIDC.scopes];
}

// ---------------------------------------------------------------------------
// PKCE S256 + cryptographically random state/nonce
// ---------------------------------------------------------------------------

export function isValidPkceVerifier(verifier) {
  return typeof verifier === 'string' && PKCE_VERIFIER_RE.test(verifier);
}

export function isValidPkceS256Challenge(challenge) {
  return typeof challenge === 'string' && PKCE_CHALLENGE_RE.test(challenge);
}

export function pkceChallengeS256(verifier) {
  if (!isValidPkceVerifier(verifier)) fail('invalid_pkce_verifier', 'PKCE verifier must be 43-128 unreserved characters');
  return sha256b64url(verifier);
}

export function verifyPkceS256(verifier, challenge) {
  if (!isValidPkceVerifier(verifier) || !isValidPkceS256Challenge(challenge)) return false;
  return timingSafeEqualStrings(pkceChallengeS256(verifier), challenge);
}

/** New verifier (32 random bytes -> 43 chars) and its S256 challenge. */
export function createPkcePair() {
  const verifier = b64url(randomBytes(32));
  return Object.freeze({ verifier, challenge: pkceChallengeS256(verifier), method: 'S256' });
}

function createRandomOpaque(name, bytes) {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 64) {
    fail('invalid_config', 'random byte count must be an integer between 16 and 64');
  }
  return { name, value: b64url(randomBytes(bytes)) };
}

/** 256-bit (default) base64url state; never accepts fewer than 128 bits. */
export function createRandomState(bytes = 32) {
  return createRandomOpaque('state', bytes).value;
}

/** 256-bit (default) base64url OIDC nonce; never accepts fewer than 128 bits. */
export function createRandomNonce(bytes = 32) {
  return createRandomOpaque('nonce', bytes).value;
}

// ---------------------------------------------------------------------------
// Allowlisted local return targets
// ---------------------------------------------------------------------------

export const DEFAULT_RETURN_TARGET_PATHS = Object.freeze(['/v3', '/v6']);

function normalizeAllowedPaths(allowedPaths) {
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) {
    fail('invalid_config', 'allowedPaths must be a non-empty array of local paths');
  }
  const out = [];
  for (const raw of allowedPaths) {
    if (
      typeof raw !== 'string' ||
      !raw.startsWith('/') ||
      raw.startsWith('//') ||
      /[\\?#\s\u0000-\u001f\u007f]/.test(raw)
    ) {
      fail('invalid_config', 'allowedPaths entries must be plain local paths such as /v3');
    }
    let decoded;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      fail('invalid_config', 'allowedPaths entry has invalid percent encoding');
    }
    if (decoded.includes('..') || decoded.includes('//') || decoded.includes('\\')) {
      fail('invalid_config', 'allowedPaths entry must not contain traversal or backslashes');
    }
    const normalized = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
    if (!out.includes(normalized)) out.push(normalized);
  }
  return out;
}

/**
 * True only for a same-context local path whose decoded pathname sits inside
 * one of the allowlisted path prefixes (segment boundary aware).
 */
export function isAllowedReturnTarget(value, allowedPaths = DEFAULT_RETURN_TARGET_PATHS) {
  const allowed = normalizeAllowedPaths(allowedPaths);
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return false;
  if (/[\\\u0000-\u001f\u007f#]/.test(value)) return false;
  let url;
  try {
    url = new URL(value, 'https://return-target.invalid');
  } catch {
    return false;
  }
  if (url.origin !== 'https://return-target.invalid' || url.username || url.password) return false;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  if (
    decodedPath.startsWith('//') ||
    decodedPath.includes('//') ||
    decodedPath.includes('\\') ||
    /(^|\/)\.\.(\/|$)/.test(decodedPath)
  ) {
    return false;
  }
  return allowed.some((prefix) => prefix === '/' || decodedPath === prefix || decodedPath.startsWith(`${prefix}/`));
}

/** Resolve a requested returnTo to an allowlisted path, or fail closed. */
export function normalizeReturnTarget(
  value,
  { allowedPaths = DEFAULT_RETURN_TARGET_PATHS, fallback = '/v3' } = {},
) {
  const allowed = normalizeAllowedPaths(allowedPaths);
  let target = value;
  if (target === undefined || target === null || target === '') target = fallback;
  if (target === null || !isAllowedReturnTarget(target, allowed)) {
    fail('return_target_not_allowed', 'returnTo is not an allowlisted local path');
  }
  return target;
}

// ---------------------------------------------------------------------------
// Google authorization URL + callback parsing
// ---------------------------------------------------------------------------

function assertAuthorizationEndpoint(endpoint) {
  if (endpoint === GOOGLE_OIDC.authorizationEndpoint) return;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    fail('invalid_authorization_endpoint', 'authorizationEndpoint must be the Google endpoint or a loopback test endpoint');
  }
  if (
    url.protocol !== 'http:' ||
    !isLoopbackHostname(url.hostname) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    fail('invalid_authorization_endpoint', 'authorizationEndpoint must be the Google endpoint or a loopback http test endpoint');
  }
}

function assertPrompt(prompt) {
  if (typeof prompt !== 'string' || prompt.length === 0 || prompt.length > 100) {
    fail('invalid_prompt', 'prompt must be a space-separated list of consent, select_account, or none');
  }
  const parts = prompt.split(/\s+/).filter(Boolean);
  const allowed = ['none', 'consent', 'select_account'];
  if (parts.length === 0 || parts.some((part) => !allowed.includes(part))) {
    fail('invalid_prompt', 'prompt must be a space-separated list of consent, select_account, or none');
  }
  if (parts.includes('none') && parts.some((part) => part !== 'none')) {
    fail('invalid_prompt', 'prompt=none cannot be combined with other prompt values');
  }
  return parts.join(' ');
}

/**
 * Build the Google authorization URL. Fixed: response_type=code, PKCE S256,
 * scope exactly "openid email profile" (never offline/offline_access), plus
 * state and nonce. `authorizationEndpoint` is overridable only to the Google
 * endpoint or a loopback http test endpoint.
 */
export function buildGoogleAuthorizationUrl(options = {}) {
  const {
    clientId,
    redirectUri,
    state,
    nonce,
    codeChallenge,
    codeChallengeMethod = GOOGLE_OIDC.pkceMethod,
    scopes = GOOGLE_OIDC.scopes,
    responseType = GOOGLE_OIDC.responseType,
    loginHint,
    prompt,
    hd,
    authorizationEndpoint = GOOGLE_OIDC.authorizationEndpoint,
  } = options || {};

  assertGoogleClientId(clientId);
  assertGoogleRedirectUri(redirectUri);
  assertOpaque(state, 'state');
  assertOpaque(nonce, 'nonce');
  if (codeChallengeMethod !== 'S256') fail('pkce_method_not_allowed', 'PKCE method must be S256');
  if (!isValidPkceS256Challenge(codeChallenge)) {
    fail('invalid_pkce_challenge', 'codeChallenge must be a base64url SHA-256 challenge (43 chars)');
  }
  if (responseType !== 'code') fail('response_type_not_allowed', 'response_type must be exactly code');
  const scope = assertGoogleScopes(scopes);
  assertAuthorizationEndpoint(authorizationEndpoint);

  const params = new URLSearchParams();
  params.set('client_id', clientId);
  params.set('redirect_uri', redirectUri);
  params.set('response_type', 'code');
  params.set('scope', scope.join(' '));
  params.set('state', state);
  params.set('nonce', nonce);
  params.set('code_challenge', codeChallenge);
  params.set('code_challenge_method', 'S256');
  if (loginHint !== undefined && loginHint !== null) {
    if (typeof loginHint !== 'string' || loginHint.length > 320 || /[\r\n\u0000]/.test(loginHint)) {
      fail('invalid_login_hint', 'loginHint is malformed');
    }
    params.set('login_hint', loginHint);
  }
  if (prompt !== undefined && prompt !== null) params.set('prompt', assertPrompt(prompt));
  if (hd !== undefined && hd !== null) {
    if (typeof hd !== 'string' || hd.length > 253 || !/^[A-Za-z0-9.-]+$/.test(hd)) fail('invalid_hd', 'hd is malformed');
    params.set('hd', hd.toLowerCase());
  }
  const separator = authorizationEndpoint.includes('?') ? '&' : '?';
  return `${authorizationEndpoint}${separator}${params.toString()}`;
}

function callbackSearchParams(input) {
  if (input instanceof URL) return input.searchParams;
  if (typeof input === 'string') {
    const text = input.startsWith('?') ? input.slice(1) : input;
    if (/^https?:\/\//i.test(input)) {
      try {
        return new URL(input).searchParams;
      } catch {
        fail('invalid_callback', 'callback URL is malformed');
      }
    }
    return new URLSearchParams(text);
  }
  if (isPlainObject(input)) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        if (value.length !== 1) fail('duplicate_parameter', `callback parameter "${key}" is repeated`);
        params.append(key, String(value[0]));
      } else {
        params.append(key, String(value));
      }
    }
    return params;
  }
  fail('invalid_callback', 'callback input must be a URL, query string, or parameter object');
}

function validateGrantedScopes(scopes) {
  if (scopes.includes('offline_access')) {
    fail('offline_access_not_allowed', 'offline access was not requested and is refused');
  }
  const set = new Set(scopes);
  if (
    scopes.length !== GOOGLE_OIDC.scopes.length ||
    set.size !== GOOGLE_OIDC.scopes.length ||
    !GOOGLE_OIDC.scopes.every((scope) => set.has(scope))
  ) {
    fail('scope_not_allowed', 'granted scope must be exactly openid email profile');
  }
  return [...GOOGLE_OIDC.scopes];
}

/**
 * Parse and structurally validate a Google authorization-code callback.
 * Returns { code, state, error, errorDescription, scope, iss }; provider
 * denial is returned as data (error) so callers can close the attempt.
 * Duplicate parameters, non-Google iss, bad scope, and malformed values throw.
 */
export function parseAuthorizationCallback(input) {
  const params = callbackSearchParams(input);
  const counts = new Map();
  for (const [key] of params) {
    const count = (counts.get(key) || 0) + 1;
    counts.set(key, count);
    if (count > 1) fail('duplicate_parameter', `callback parameter "${key}" is repeated`);
  }
  const state = params.get('state');
  const code = params.get('code');
  const error = params.get('error');
  const errorDescription = params.get('error_description');
  const iss = params.get('iss');
  if (state !== null && (state.length === 0 || state.length > 512)) fail('invalid_callback', 'state is malformed');
  if (iss !== null && !GOOGLE_OIDC.issuers.includes(iss)) {
    fail('callback_issuer_invalid', 'callback iss is not a Google issuer');
  }
  if (error !== null) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(error)) fail('invalid_callback', 'error parameter is malformed');
    return Object.freeze({
      error,
      errorDescription: typeof errorDescription === 'string' ? errorDescription.slice(0, 200) : null,
      code: null,
      state: state || null,
      scope: Object.freeze([]),
      iss: iss || null,
    });
  }
  if (!state) fail('missing_state', 'callback has no state');
  if (!code) fail('missing_code', 'callback has no authorization code');
  if (code.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(code)) fail('invalid_callback', 'code is malformed');
  const scopeRaw = params.get('scope');
  if (!scopeRaw) fail('scope_not_allowed', 'callback has no granted scope');
  const scope = validateGrantedScopes(scopeRaw.split(/\s+/).filter(Boolean));
  return Object.freeze({ error: null, errorDescription: null, code, state, scope: Object.freeze(scope), iss: iss || null });
}

// ---------------------------------------------------------------------------
// Single-use authorization attempts
// ---------------------------------------------------------------------------

/**
 * In-memory attempt store. Every attempt binds state, nonce, PKCE verifier,
 * redirect URI, allowlisted returnTo, channel, and (optionally) a hashed
 * browser binding. Callbacks are accepted once and only before expiry and
 * after cancellation is ruled out; late replay is refused.
 */
export function createAuthAttemptStore({
  now = Date.now,
  ttlMs = AUTH_DEFAULTS.attemptTtlMs,
  allowedReturnTargets = DEFAULT_RETURN_TARGET_PATHS,
  maxPending = 1000,
} = {}) {
  assertPositiveMs('ttlMs', ttlMs);
  if (!Number.isInteger(maxPending) || maxPending < 1) fail('invalid_config', 'maxPending must be a positive integer');
  const allowed = normalizeAllowedPaths(allowedReturnTargets);
  const attempts = new Map();
  const stateIndex = new Map();

  const atOf = (value) => assertClock(value === undefined || value === null ? now() : value);

  function hashBinding(binding) {
    if (binding === undefined || binding === null) return null;
    if (typeof binding !== 'string' || binding.length === 0 || binding.length > 1024) {
      fail('invalid_binding', 'binding must be a non-empty string');
    }
    return sha256hex(binding);
  }

  function view(record) {
    return Object.freeze({
      attemptId: record.attemptId,
      status: record.status,
      returnTo: record.returnTo,
      channel: record.channel,
      redirectUri: record.redirectUri,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      consumedAt: record.consumedAt,
      cancelledAt: record.cancelledAt,
      expiredAt: record.expiredAt,
      bindingRequired: record.bindingHash !== null,
    });
  }

  function recordForState(state) {
    if (typeof state !== 'string' || state.length === 0) fail('state_mismatch', 'authorization state does not match a pending attempt');
    const id = stateIndex.get(state);
    const record = id ? attempts.get(id) : null;
    if (!record) fail('state_mismatch', 'authorization state does not match a pending attempt');
    return record;
  }

  function checkBinding(record, binding) {
    if (record.bindingHash === null) return;
    if (typeof binding !== 'string' || !timingSafeEqualStrings(sha256hex(binding), record.bindingHash)) {
      fail('callback_binding_mismatch', 'callback does not belong to the browser that started this attempt');
    }
  }

  function pendingCount() {
    let count = 0;
    for (const record of attempts.values()) if (record.status === 'pending') count += 1;
    return count;
  }

  function beginAuthorization(options = {}) {
    const { returnTo, redirectUri, channel, ttlMs: customTtl, binding, now: requestedNow } = options || {};
    const at = atOf(requestedNow);
    expireDue(at);
    if (pendingCount() >= maxPending) fail('too_many_pending_attempts', 'too many pending authorization attempts');
    assertChannel(channel);
    const fallback = allowed.includes('/v3') ? '/v3' : allowed[0];
    const safeReturnTo = normalizeReturnTarget(returnTo, { allowedPaths: allowed, fallback });
    assertGoogleRedirectUri(redirectUri);
    const ttl = customTtl === undefined ? ttlMs : customTtl;
    assertPositiveMs('ttlMs', ttl);
    const bindingHash = hashBinding(binding);
    const state = createRandomState(32);
    const nonce = createRandomNonce(32);
    const pkce = createPkcePair();
    const attemptId = `authreq_${randomUUID()}`;
    const record = {
      attemptId,
      state,
      nonce,
      codeVerifier: pkce.verifier,
      codeChallenge: pkce.challenge,
      redirectUri,
      returnTo: safeReturnTo,
      channel,
      bindingHash,
      createdAt: at,
      expiresAt: at + ttl,
      status: 'pending',
      consumedAt: null,
      cancelledAt: null,
      expiredAt: null,
    };
    attempts.set(attemptId, record);
    stateIndex.set(state, attemptId);
    return Object.freeze({
      attemptId,
      state,
      nonce,
      codeVerifier: pkce.verifier,
      codeChallenge: pkce.challenge,
      redirectUri,
      returnTo: safeReturnTo,
      channel,
      createdAt: at,
      expiresAt: record.expiresAt,
    });
  }

  /** begin + buildGoogleAuthorizationUrl; on builder failure no attempt is left behind. */
  function beginGoogleAuthorization(options = {}) {
    const {
      clientId,
      redirectUri,
      returnTo,
      channel,
      binding,
      ttlMs: customTtl,
      loginHint,
      prompt,
      hd,
      authorizationEndpoint,
      now: requestedNow,
    } = options || {};
    const attempt = beginAuthorization({ returnTo, redirectUri, channel, binding, ttlMs: customTtl, now: requestedNow });
    let url;
    try {
      url = buildGoogleAuthorizationUrl({
        clientId,
        redirectUri,
        state: attempt.state,
        nonce: attempt.nonce,
        codeChallenge: attempt.codeChallenge,
        loginHint,
        prompt,
        hd,
        authorizationEndpoint,
      });
    } catch (error) {
      attempts.delete(attempt.attemptId);
      stateIndex.delete(attempt.state);
      throw error;
    }
    return Object.freeze({ attemptId: attempt.attemptId, url, expiresAt: attempt.expiresAt });
  }

  function handleCallback(options = {}) {
    const { callbackUrl, params, binding, channel, now: requestedNow } = options || {};
    const at = atOf(requestedNow);
    assertChannel(channel);
    if ((callbackUrl === undefined) === (params === undefined)) {
      fail('invalid_callback', 'provide exactly one of callbackUrl or params');
    }
    const parsed = parseAuthorizationCallback(callbackUrl !== undefined ? callbackUrl : params);

    if (parsed.error) {
      // A denial is only allowed to close the attempt bound to its state and browser.
      if (parsed.state) {
        const id = stateIndex.get(parsed.state);
        const record = id ? attempts.get(id) : null;
        if (record) {
          checkBinding(record, binding);
          if (record.channel !== channel) {
            fail('channel_mismatch', 'callback channel does not match the attempt channel');
          }
          if (record.status === 'pending' && at < record.expiresAt) {
            record.status = 'cancelled';
            record.cancelledAt = at;
          }
        }
      }
      fail('authorization_denied', 'Google sign-in was cancelled or denied', { providerError: parsed.error });
    }

    const record = recordForState(parsed.state);
    checkBinding(record, binding);
    if (record.channel !== channel) fail('channel_mismatch', 'callback channel does not match the attempt channel');
    if (at < record.createdAt) fail('invalid_clock', 'callback time precedes the attempt creation time');
    if (record.status === 'consumed') fail('attempt_replayed', 'authorization callback was already used');
    if (record.status === 'cancelled') fail('attempt_cancelled', 'authorization attempt was cancelled');
    if (record.status === 'expired' || at >= record.expiresAt) {
      if (record.status === 'pending') {
        record.status = 'expired';
        record.expiredAt = at;
      }
      fail('attempt_expired', 'authorization attempt has expired');
    }
    // Consume before returning so a duplicate callback can never be redeemed.
    record.status = 'consumed';
    record.consumedAt = at;
    return Object.freeze({
      attemptId: record.attemptId,
      code: parsed.code,
      codeVerifier: record.codeVerifier,
      codeChallenge: record.codeChallenge,
      nonce: record.nonce,
      redirectUri: record.redirectUri,
      returnTo: record.returnTo,
      channel: record.channel,
      scope: parsed.scope,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    });
  }

  function cancel(target, { binding, now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    const record = attempts.get(target) || (stateIndex.has(target) ? attempts.get(stateIndex.get(target)) : null);
    if (!record) fail('state_mismatch', 'authorization attempt not found');
    checkBinding(record, binding);
    if (record.status === 'consumed') fail('attempt_replayed', 'authorization callback was already used');
    if (record.status === 'cancelled') return view(record);
    if (record.status === 'expired' || at >= record.expiresAt) {
      if (record.status === 'pending') {
        record.status = 'expired';
        record.expiredAt = at;
      }
      fail('attempt_expired', 'authorization attempt has expired');
    }
    record.status = 'cancelled';
    record.cancelledAt = at;
    return view(record);
  }

  function expireDue(requestedNow) {
    const at = atOf(requestedNow);
    let count = 0;
    for (const record of attempts.values()) {
      if (record.status === 'pending' && at >= record.expiresAt) {
        record.status = 'expired';
        record.expiredAt = at;
        count += 1;
      }
    }
    return count;
  }

  function peek(attemptId) {
    const record = attempts.get(attemptId);
    return record ? view(record) : null;
  }

  function prune({ now: requestedNow, retentionMs = AUTH_DEFAULTS.attemptRetentionMs } = {}) {
    const at = atOf(requestedNow);
    assertPositiveMs('retentionMs', retentionMs);
    let removed = 0;
    for (const [attemptId, record] of attempts) {
      if (record.status === 'pending') continue;
      const endedAt = record.consumedAt ?? record.cancelledAt ?? record.expiredAt ?? 0;
      if (at - endedAt >= retentionMs) {
        attempts.delete(attemptId);
        stateIndex.delete(record.state);
        removed += 1;
      }
    }
    return removed;
  }

  return Object.freeze({
    beginAuthorization,
    beginGoogleAuthorization,
    handleCallback,
    cancel,
    expireDue,
    peek,
    prune,
  });
}

// ---------------------------------------------------------------------------
// Google ID token claim verification (server-side; signature check injected)
// ---------------------------------------------------------------------------

/** Validate a Google `sub` and return the only allowed identity key form. */
export function googleIdentityKey(subject) {
  if (typeof subject !== 'string' || !SUBJECT_RE.test(subject)) {
    fail('id_token_subject_invalid', 'Google subject must be the stable non-email sub claim');
  }
  return `google:${subject}`;
}

function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 320 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : null;
  } catch {
    return null;
  }
}

/**
 * Verify Google ID-token claims only (the caller has already verified the
 * signature, or gets the claims from verifyGoogleIdToken below). Enforces:
 * issuer is accounts.google.com or https://accounts.google.com; aud includes
 * clientId; azp equals clientId when present and is required for multi-aud;
 * exp is in the future (strict, modulo clockSkewMs); nbf is not in the future;
 * iat is not in the future and, if maxTokenAgeMs is set, not too old; nonce
 * matches; sub is the stable identity. Email is exposed only when
 * email_verified === true and its shape is valid.
 */
export function verifyGoogleIdTokenClaims(claims, options = {}) {
  const {
    clientId,
    nonce,
    now = Date.now(),
    clockSkewMs = AUTH_DEFAULTS.clockSkewMs,
    maxTokenAgeMs = null,
    requireAzp,
  } = options || {};
  assertGoogleClientId(clientId);
  if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 1024) {
    fail('invalid_nonce', 'expected nonce must be a non-empty string');
  }
  if (!isPlainObject(claims)) fail('id_token_malformed', 'ID token payload must be a JSON object');
  assertClock(now);
  if (!isFiniteTime(clockSkewMs)) fail('invalid_config', 'clockSkewMs must be a non-negative number');
  if (maxTokenAgeMs !== null && maxTokenAgeMs !== undefined) assertPositiveMs('maxTokenAgeMs', maxTokenAgeMs);

  if (!GOOGLE_OIDC.issuers.includes(claims.iss)) fail('id_token_issuer_invalid', 'ID token issuer is not Google');

  let audiences;
  if (typeof claims.aud === 'string') audiences = [claims.aud];
  else if (
    Array.isArray(claims.aud) &&
    claims.aud.length > 0 &&
    claims.aud.every((value) => typeof value === 'string')
  ) {
    audiences = claims.aud;
  } else {
    fail('id_token_audience_invalid', 'ID token audience is malformed');
  }
  if (!audiences.includes(clientId)) fail('id_token_audience_invalid', 'ID token audience is not this client');

  const azpRequired = requireAzp === undefined ? audiences.length > 1 : requireAzp === true;
  if (claims.azp !== undefined) {
    if (typeof claims.azp !== 'string' || claims.azp !== clientId) {
      fail('id_token_azp_invalid', 'ID token azp is not this client');
    }
  } else if (azpRequired) {
    fail('id_token_azp_missing', 'ID token azp is required for this audience');
  }

  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
    fail('id_token_expiry_invalid', 'ID token exp is missing or malformed');
  }
  if (now >= claims.exp * 1000 + clockSkewMs) fail('id_token_expired', 'ID token has expired');

  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf)) {
      fail('id_token_nbf_invalid', 'ID token nbf is malformed');
    }
    if (now + clockSkewMs < claims.nbf * 1000) fail('id_token_not_yet_valid', 'ID token is not valid yet');
  }

  if (claims.iat !== undefined) {
    if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) {
      fail('id_token_iat_invalid', 'ID token iat is malformed');
    }
    if (claims.iat * 1000 > now + clockSkewMs) fail('id_token_issued_in_future', 'ID token was issued in the future');
    if (maxTokenAgeMs !== null && maxTokenAgeMs !== undefined && now - claims.iat * 1000 > maxTokenAgeMs + clockSkewMs) {
      fail('id_token_too_old', 'ID token is older than the allowed maximum age');
    }
  } else if (maxTokenAgeMs !== null && maxTokenAgeMs !== undefined) {
    fail('id_token_iat_missing', 'ID token iat is required when maxTokenAgeMs is set');
  }

  if (typeof claims.nonce !== 'string' || !timingSafeEqualStrings(claims.nonce, nonce)) {
    fail('id_token_nonce_mismatch', 'ID token nonce does not match this authorization attempt');
  }

  const identityKey = googleIdentityKey(claims.sub);
  const rawEmail = typeof claims.email === 'string' ? claims.email.trim() : null;
  const emailVerified = claims.email_verified === true && isValidEmail(rawEmail);
  const email = emailVerified ? rawEmail : null;
  const rawName = typeof claims.name === 'string' ? claims.name.trim() : null;
  const displayName = rawName && rawName.length <= 200 ? rawName : null;
  const avatarUrl = httpsUrl(claims.picture);

  return Object.freeze({
    provider: 'google',
    identityKey,
    subject: claims.sub,
    issuer: claims.iss,
    clientId,
    email,
    emailVerified,
    hasUnverifiedEmail: !emailVerified && typeof claims.email === 'string',
    displayName,
    avatarUrl,
    issuedAt: typeof claims.iat === 'number' ? claims.iat * 1000 : null,
    expiresAt: claims.exp * 1000,
  });
}

function decodeJwtPart(part, label) {
  if (typeof part !== 'string' || part.length === 0 || part.length > 32768 || !/^[A-Za-z0-9_-]+$/.test(part)) {
    fail('id_token_malformed', `ID token ${label} is not base64url`);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    fail('id_token_malformed', `ID token ${label} is not JSON`);
  }
  if (!isPlainObject(parsed)) fail('id_token_malformed', `ID token ${label} is not a JSON object`);
  return parsed;
}

/**
 * Server-side ID token verification.
 *
 * `verifySignature({ signingInput, signature, header })` is REQUIRED and must
 * resolve to `true` only after a real cryptographic check of the RS256
 * signature against Google's JWKS (selected by header.kid) using a vetted
 * library. This helper never accepts unverified claims and does not fetch keys
 * or implement RSA itself; it enforces the algorithm allowlist (RS256 only),
 * header sanity, and all claim checks from verifyGoogleIdTokenClaims.
 */
export async function verifyGoogleIdToken(options = {}) {
  const {
    idToken,
    clientId,
    nonce,
    verifySignature,
    now,
    clockSkewMs,
    maxTokenAgeMs,
    requireAzp,
  } = options || {};
  if (typeof verifySignature !== 'function') {
    fail('signature_verifier_required', 'verifySignature({ signingInput, signature, header }) is required');
  }
  if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 65536) {
    fail('id_token_malformed', 'ID token must be a compact JWT string');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    fail('id_token_malformed', 'ID token must have three non-empty parts');
  }
  const header = decodeJwtPart(parts[0], 'header');
  const payload = decodeJwtPart(parts[1], 'payload');
  if (header.alg !== 'RS256') fail('id_token_alg_not_allowed', 'Google ID tokens must use RS256');
  if (header.crit !== undefined || header.jku !== undefined || header.jwk !== undefined || header.x5u !== undefined) {
    fail('id_token_header_unsupported', 'ID token header contains unsupported parameters');
  }
  if (typeof header.kid !== 'string' || header.kid.length === 0 || header.kid.length > 512) {
    fail('id_token_missing_key_id', 'ID token header must carry a key id');
  }
  let signature;
  try {
    signature = Buffer.from(parts[2], 'base64url');
  } catch {
    fail('id_token_malformed', 'ID token signature is not base64url');
  }
  if (signature.length === 0) fail('id_token_malformed', 'ID token signature is empty');

  const signingInput = `${parts[0]}.${parts[1]}`;
  let verified;
  try {
    verified = await verifySignature({
      signingInput,
      signature,
      header: Object.freeze({ alg: header.alg, kid: header.kid, typ: typeof header.typ === 'string' ? header.typ : undefined }),
    });
  } catch {
    fail('id_token_signature_invalid', 'ID token signature verification failed');
  }
  if (verified !== true) fail('id_token_signature_invalid', 'ID token signature verification failed');

  return verifyGoogleIdTokenClaims(payload, { clientId, nonce, now, clockSkewMs, maxTokenAgeMs, requireAzp });
}

/**
 * Derive the profile fields that may be applied to the account found by
 * identityKey. Accepts either the normalized identity returned by
 * verifyGoogleIdTokenClaims/verifyGoogleIdToken, or raw ID-token claims that
 * the caller has ALREADY verified. `sub` is the identity; email/name/picture
 * are profile data. An email is applied only when email_verified === true and
 * well-formed; an unverified email is skipped and never clears/downgrades an
 * existing email. `existing.identityKey`, when given, must match (no
 * email-based linking).
 */
export function resolveGoogleProfileUpdate(source, { existing = {} } = {}) {
  if (!isPlainObject(source)) fail('id_token_malformed', 'claims or verified identity must be an object');
  const isVerifiedIdentity =
    source.provider === 'google' &&
    typeof source.identityKey === 'string' &&
    typeof source.subject === 'string' &&
    typeof source.emailVerified === 'boolean' &&
    source.sub === undefined;
  if (isVerifiedIdentity) {
    const identityKey = googleIdentityKey(source.subject);
    if (source.identityKey !== identityKey) {
      fail('invalid_identity_key', 'verified identity must be the google:<subject> mapping');
    }
    if (existing && existing.identityKey !== undefined && existing.identityKey !== identityKey) {
      fail('identity_key_mismatch', 'profile updates must target the same stable subject, never be linked by email');
    }
    const apply = {};
    const skipped = [];
    if (source.displayName !== null && source.displayName !== undefined) {
      const name = typeof source.displayName === 'string' ? source.displayName.trim() : '';
      if (name && name.length <= 200) apply.displayName = name;
      else skipped.push('name_rejected');
    }
    if (source.avatarUrl !== null && source.avatarUrl !== undefined) {
      const picture = httpsUrl(source.avatarUrl);
      if (picture) apply.avatarUrl = picture;
      else skipped.push('avatar_rejected');
    }
    if (source.emailVerified === true) {
      if (isValidEmail(source.email)) {
        apply.email = source.email;
        apply.emailVerified = true;
      } else {
        skipped.push('email_unverified');
      }
    } else if (source.hasUnverifiedEmail === true) {
      skipped.push('email_unverified');
    }
    return Object.freeze({
      provider: 'google',
      identityKey,
      apply: Object.freeze(apply),
      skipped: Object.freeze(skipped),
    });
  }
  const claims = source;
  const identityKey = googleIdentityKey(claims.sub);
  if (existing && existing.identityKey !== undefined && existing.identityKey !== identityKey) {
    fail('identity_key_mismatch', 'profile updates must target the same stable subject, never be linked by email');
  }
  const apply = {};
  const skipped = [];
  if (claims.name !== undefined) {
    const name = typeof claims.name === 'string' ? claims.name.trim() : '';
    if (name && name.length <= 200) apply.displayName = name;
    else skipped.push('name_rejected');
  }
  if (claims.picture !== undefined) {
    const picture = httpsUrl(claims.picture);
    if (picture) apply.avatarUrl = picture;
    else skipped.push('avatar_rejected');
  }
  if (claims.email !== undefined) {
    const email = typeof claims.email === 'string' ? claims.email.trim() : '';
    if (claims.email_verified === true && isValidEmail(email)) {
      apply.email = email;
      apply.emailVerified = true;
    } else {
      skipped.push('email_unverified');
    }
  }
  return Object.freeze({
    provider: 'google',
    identityKey,
    apply: Object.freeze(apply),
    skipped: Object.freeze(skipped),
  });
}

// ---------------------------------------------------------------------------
// Session store: hashed tokens only, rotation, idle+absolute TTL, lock,
// sign-out-everywhere, fresh re-auth, channel isolation
// ---------------------------------------------------------------------------

const SESSION_TOKEN_PREFIX = 'shsess_';
const IDENTITY_KEY_RE = /^google:[A-Za-z0-9._-]{1,255}$/;

/** SHA-256 hash used as the ONLY stored form of a session token. */
export function hashSessionToken(token) {
  if (typeof token !== 'string' || token.length === 0) {
    fail('invalid_session_token', 'session token must be a non-empty string');
  }
  return `sha256:${sha256hex(token)}`;
}

function generateSessionToken(tokenBytes) {
  return `${SESSION_TOKEN_PREFIX}${randomBytes(tokenBytes).toString('base64url')}`;
}

function validateIdentityKey(identityKey) {
  if (typeof identityKey !== 'string' || !IDENTITY_KEY_RE.test(identityKey)) {
    fail('invalid_identity_key', 'identityKey must be the stable google:<sub> mapping (never email/name/avatar)');
  }
  return identityKey;
}

function validateUserId(userId) {
  if (typeof userId !== 'string' || userId.length === 0 || userId.length > 256 || /[\u0000-\u001f\u007f]/.test(userId)) {
    fail('invalid_user_id', 'userId must be a non-empty string');
  }
  return userId;
}

/**
 * In-memory session store. Records hold only a SHA-256 token hash; the
 * plaintext token is returned once at issue/rotate time and never stored.
 * Timestamps are epoch ms; pass `now` per call for deterministic testing.
 */
export function createSessionStore({
  now = Date.now,
  idleTtlMs = AUTH_DEFAULTS.sessionIdleTtlMs,
  absoluteTtlMs = AUTH_DEFAULTS.sessionAbsoluteTtlMs,
  reAuthWindowMs = AUTH_DEFAULTS.reAuthWindowMs,
  tokenBytes = AUTH_DEFAULTS.tokenBytes,
  channels = CHANNEL_NAMES,
  detectRotationReuse = true,
} = {}) {
  assertPositiveMs('idleTtlMs', idleTtlMs);
  assertPositiveMs('absoluteTtlMs', absoluteTtlMs);
  assertPositiveMs('reAuthWindowMs', reAuthWindowMs);
  if (!Number.isInteger(tokenBytes) || tokenBytes < 16 || tokenBytes > 64) {
    fail('invalid_config', 'tokenBytes must be an integer between 16 and 64');
  }
  if (!Array.isArray(channels) || channels.length === 0) fail('invalid_config', 'channels must be a non-empty array');
  for (const channel of channels) assertChannel(channel);
  if (new Set(channels).size !== channels.length) fail('invalid_config', 'channels must be unique');
  const allowedChannels = [...channels];

  const records = new Map();
  const tokenIndex = new Map();
  const rotatedIndex = new Map();

  const atOf = (value) => assertClock(value === undefined || value === null ? now() : value);

  function statusOf(record, at) {
    if (record.revokedAt !== null) return 'revoked';
    if (record.lockedAt !== null) return 'locked';
    if (at >= record.absoluteExpiresAt) return 'expired_absolute';
    if (at - record.lastSeenAt >= idleTtlMs) return 'expired_idle';
    return 'active';
  }

  function viewOf(record, at) {
    return Object.freeze({
      id: record.id,
      userId: record.userId,
      identityKey: record.identityKey,
      channel: record.channel,
      createdAt: record.createdAt,
      lastSeenAt: record.lastSeenAt,
      lastReauthAt: record.lastReauthAt,
      idleExpiresAt: record.lastSeenAt + idleTtlMs,
      absoluteExpiresAt: record.absoluteExpiresAt,
      locked: record.lockedAt !== null,
      revoked: record.revokedAt !== null,
      revokedAt: record.revokedAt,
      rotationCount: record.rotationCount,
      status: statusOf(record, at),
    });
  }

  function assertUsable(record, at) {
    if (at < record.createdAt) fail('invalid_clock', 'time precedes session creation');
    if (record.revokedAt !== null) fail('session_revoked', 'session has been revoked');
    if (record.lockedAt !== null) fail('session_locked', 'session is locked; fresh re-authentication is required');
    if (at >= record.absoluteExpiresAt) fail('session_expired_absolute', 'session reached its absolute lifetime');
    if (at - record.lastSeenAt >= idleTtlMs) fail('session_expired_idle', 'session expired after inactivity');
  }

  function assertRenewable(record, at) {
    if (at < record.createdAt) fail('invalid_clock', 'time precedes session creation');
    if (record.revokedAt !== null) fail('session_revoked', 'session has been revoked');
    if (at >= record.absoluteExpiresAt) fail('session_expired_absolute', 'session reached its absolute lifetime');
    if (at - record.lastSeenAt >= idleTtlMs) fail('session_expired_idle', 'session expired after inactivity');
  }

  function recordForToken(token, at) {
    const hash = hashSessionToken(token);
    const id = tokenIndex.get(hash);
    if (id) return records.get(id);
    const rotatedId = rotatedIndex.get(hash);
    if (rotatedId && detectRotationReuse) {
      const record = records.get(rotatedId);
      if (record && record.revokedAt === null) {
        record.revokedAt = at;
        record.revokeReason = 'rotated_token_reuse';
      }
      fail('session_token_reused', 'a rotated session token was presented');
    }
    fail('session_invalid', 'session token is not valid');
  }

  function replaceToken(record, at) {
    const oldHash = record.tokenHash;
    tokenIndex.delete(oldHash);
    rotatedIndex.set(oldHash, record.id);
    const token = generateSessionToken(tokenBytes);
    const hash = hashSessionToken(token);
    record.tokenHash = hash;
    record.rotationCount += 1;
    record.lastSeenAt = at;
    tokenIndex.set(hash, record.id);
    return token;
  }

  function issue({ userId, identityKey, channel, now: requestedNow } = {}) {
    validateUserId(userId);
    validateIdentityKey(identityKey);
    assertChannel(channel, allowedChannels);
    const at = atOf(requestedNow);
    const id = `ses_${randomBytes(12).toString('hex')}`;
    const token = generateSessionToken(tokenBytes);
    const record = {
      id,
      userId,
      identityKey,
      channel,
      tokenHash: hashSessionToken(token),
      createdAt: at,
      lastSeenAt: at,
      lastReauthAt: at,
      absoluteExpiresAt: at + absoluteTtlMs,
      lockedAt: null,
      revokedAt: null,
      revokeReason: null,
      rotationCount: 0,
    };
    records.set(id, record);
    tokenIndex.set(record.tokenHash, id);
    return Object.freeze({ token, session: viewOf(record, at) });
  }

  function authenticate(token, { channel, now: requestedNow, touch = true } = {}) {
    const at = atOf(requestedNow);
    assertChannel(channel, allowedChannels);
    const record = recordForToken(token, at);
    if (record.channel !== channel) fail('session_channel_mismatch', 'session is not valid for this channel');
    assertUsable(record, at);
    if (touch) record.lastSeenAt = at;
    return viewOf(record, at);
  }

  function rotate(token, { channel, now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    assertChannel(channel, allowedChannels);
    const record = recordForToken(token, at);
    if (record.channel !== channel) fail('session_channel_mismatch', 'session is not valid for this channel');
    assertUsable(record, at);
    const nextToken = replaceToken(record, at);
    return Object.freeze({ token: nextToken, session: viewOf(record, at) });
  }

  function findRecord(sessionId) {
    const record = records.get(sessionId);
    if (!record) fail('session_invalid', 'session not found');
    return record;
  }

  function revoke(sessionId, { now: requestedNow, reason = 'signed_out' } = {}) {
    const at = atOf(requestedNow);
    const record = findRecord(sessionId);
    if (record.revokedAt === null) {
      record.revokedAt = at;
      record.revokeReason = String(reason).slice(0, 60);
    }
    return viewOf(record, at);
  }

  function revokeByToken(token, { now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    const hash = hashSessionToken(token);
    const id = tokenIndex.get(hash) ?? rotatedIndex.get(hash);
    const record = id ? records.get(id) : null;
    if (!record) fail('session_invalid', 'session token is not valid');
    if (record.revokedAt === null) {
      record.revokedAt = at;
      record.revokeReason = 'signed_out';
    }
    return viewOf(record, at);
  }

  function signOutEverywhere(userId, { now: requestedNow } = {}) {
    validateUserId(userId);
    const at = atOf(requestedNow);
    const sessionIds = [];
    for (const record of records.values()) {
      if (record.userId === userId && record.revokedAt === null) {
        record.revokedAt = at;
        record.revokeReason = 'signed_out_everywhere';
        sessionIds.push(record.id);
      }
    }
    return Object.freeze({ revokedCount: sessionIds.length, sessionIds });
  }

  function lock(sessionId, { now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    const record = findRecord(sessionId);
    assertRenewable(record, at);
    if (record.lockedAt === null) record.lockedAt = at;
    return viewOf(record, at);
  }

  /**
   * Complete a fresh re-authentication for a locked/active session. Requires a
   * reauthenticatedAt timestamp within reAuthWindowMs (from a just-completed
   * Google sign-in); re-auth is impossible on revoked/expired sessions. On
   * success the lock clears, lastReauthAt refreshes, and the session token is
   * rotated (old token stops working). Absolute expiry is never extended.
   */
  function reauth(sessionId, { reauthenticatedAt, now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    const record = findRecord(sessionId);
    assertRenewable(record, at);
    if (!isFiniteTime(reauthenticatedAt) || reauthenticatedAt > at || at - reauthenticatedAt > reAuthWindowMs) {
      fail('reauth_required', 'fresh re-authentication evidence is required');
    }
    record.lockedAt = null;
    record.lastReauthAt = Math.max(record.lastReauthAt, reauthenticatedAt);
    const nextToken = replaceToken(record, at);
    return Object.freeze({ token: nextToken, session: viewOf(record, at) });
  }

  /** Step-up guard: throws reauth_required unless the last fresh re-auth is recent. */
  function assertRecentReauth(sessionId, { now: requestedNow, maxAgeMs = reAuthWindowMs } = {}) {
    const at = atOf(requestedNow);
    assertPositiveMs('maxAgeMs', maxAgeMs);
    const record = findRecord(sessionId);
    assertUsable(record, at);
    if (at - record.lastReauthAt > maxAgeMs) fail('reauth_required', 'fresh re-authentication is required for this action');
    return Object.freeze({ sessionId: record.id, reauthenticatedAt: record.lastReauthAt });
  }

  function getSession(sessionId, { now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    const record = records.get(sessionId);
    return record ? viewOf(record, at) : null;
  }

  function listSessions(userId, { includeRevoked = false, now: requestedNow } = {}) {
    const at = atOf(requestedNow);
    const list = [];
    for (const record of records.values()) {
      if (record.userId !== userId) continue;
      if (!includeRevoked && record.revokedAt !== null) continue;
      list.push(viewOf(record, at));
    }
    return list;
  }

  /**
   * Audit/test snapshot of stored records. Contains SHA-256 token hashes and
   * rotated-token hashes only — never a plaintext token.
   */
  function snapshot() {
    const rotatedBySession = new Map();
    for (const [hash, id] of rotatedIndex) {
      if (!rotatedBySession.has(id)) rotatedBySession.set(id, []);
      rotatedBySession.get(id).push(hash);
    }
    return [...records.values()].map((record) =>
      Object.freeze({ ...record, rotatedTokenHashes: Object.freeze([...(rotatedBySession.get(record.id) || [])]) }),
    );
  }

  return Object.freeze({
    issue,
    authenticate,
    rotate,
    revoke,
    revokeByToken,
    signOutEverywhere,
    lock,
    reauth,
    assertRecentReauth,
    getSession,
    listSessions,
    snapshot,
  });
}

// ===========================================================================
// TEST-ONLY — LOCAL LOOPBACK GOOGLE-STYLE IDENTITY PROVIDER
// ===========================================================================
// This block is for integration tests only. It is NOT imported, enabled, or
// referenced by runtime/release code. It refuses to start unless
// process.env.SHALL_TEST_ONLY_IDP === '1' and it binds ONLY to 127.0.0.1 on an
// ephemeral port. It simulates Google's authorization-code + PKCE S256 flow
// with a fresh RSA test key and RS256 signed ID tokens. It is not Google and
// can never certify live Google sign-in.

export const TEST_ONLY_LOOPBACK_IDP_ENV = 'SHALL_TEST_ONLY_IDP';

const TEST_ONLY_DEFAULT_USER = Object.freeze({
  sub: 'test-google-subject-0001',
  email: 'test.user@example.invalid',
  email_verified: true,
  name: 'Test Google User',
  picture: 'https://example.invalid/test-avatar.png',
});

/**
 * TEST ONLY. Start a loopback fake Google OIDC provider for integration tests.
 * Requires SHALL_TEST_ONLY_IDP=1 in the environment at call time.
 * Options: clientId, redirectUri (loopback http), users[], issuer,
 * clientSecret (optional, required on token exchange when set), codeTtlMs,
 * idTokenTtlMs, clock (() => epoch ms).
 */
export async function startLoopbackTestIdentityProvider(options = {}) {
  if (process.env[TEST_ONLY_LOOPBACK_IDP_ENV] !== '1') {
    fail('test_only_idp_disabled', 'The loopback test identity provider is test-only; set SHALL_TEST_ONLY_IDP=1 in tests');
  }
  const {
    clientId = '1234567890-test.apps.googleusercontent.com',
    redirectUri,
    users,
    issuer = 'https://accounts.google.com',
    clientSecret = null,
    codeTtlMs = 60_000,
    idTokenTtlMs = 3_600_000,
    clock = Date.now,
  } = options || {};
  assertGoogleClientId(clientId);
  assertGoogleRedirectUri(redirectUri);
  if (!GOOGLE_OIDC.issuers.includes(issuer)) fail('invalid_config', 'test issuer must be a Google issuer');
  if (clientSecret !== null && (typeof clientSecret !== 'string' || clientSecret.length === 0)) {
    fail('invalid_config', 'clientSecret must be a non-empty string or null');
  }
  assertPositiveMs('codeTtlMs', codeTtlMs);
  assertPositiveMs('idTokenTtlMs', idTokenTtlMs);
  const rawUsers = users === undefined ? [TEST_ONLY_DEFAULT_USER] : users;
  if (!Array.isArray(rawUsers) || rawUsers.length === 0) fail('invalid_config', 'users must be a non-empty array');
  const testUsers = rawUsers.map((user) => {
    if (!isPlainObject(user)) fail('invalid_config', 'each user must be an object');
    if (typeof user.sub !== 'string' || !SUBJECT_RE.test(user.sub)) fail('invalid_config', 'user.sub must be a valid Google subject');
    if (user.email !== undefined && typeof user.email !== 'string') fail('invalid_config', 'user.email must be a string');
    if (user.email_verified !== undefined && typeof user.email_verified !== 'boolean') {
      fail('invalid_config', 'user.email_verified must be a boolean');
    }
    return {
      sub: user.sub,
      email: user.email,
      email_verified: user.email_verified === true,
      name: typeof user.name === 'string' ? user.name : undefined,
      picture: typeof user.picture === 'string' ? user.picture : undefined,
    };
  });
  const nowMs = () => {
    const value = clock();
    return assertClock(value);
  };

  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = `test-only-kid-${randomBytes(6).toString('hex')}`;
  const codes = new Map();
  const requestLog = [];

  function signTestIdToken(claims = {}) {
    if (!isPlainObject(claims)) fail('invalid_config', 'claims must be an object');
    const atSeconds = Math.floor(nowMs() / 1000);
    const primary = testUsers[0];
    const base = {
      iss: issuer,
      aud: clientId,
      sub: primary.sub,
      email: primary.email,
      email_verified: primary.email_verified,
      name: primary.name,
      picture: primary.picture,
      iat: atSeconds,
      exp: atSeconds + Math.floor(idTokenTtlMs / 1000),
    };
    const payload = {};
    for (const [key, value] of Object.entries(base)) if (value !== undefined) payload[key] = value;
    for (const [key, value] of Object.entries(claims)) {
      if (value === undefined) delete payload[key];
      else payload[key] = value;
    }
    const header = { alg: 'RS256', typ: 'JWT', kid };
    const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const signature = cryptoSign('sha256', Buffer.from(signingInput, 'utf8'), privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
  }

  function verifySignature({ signingInput, signature, header } = {}) {
    if (typeof signingInput !== 'string' || !header || header.alg !== 'RS256' || header.kid !== kid) return false;
    try {
      const bytes = typeof signature === 'string' ? Buffer.from(signature, 'base64url') : Buffer.from(signature);
      return cryptoVerify('sha256', Buffer.from(signingInput, 'utf8'), publicKey, bytes) === true;
    } catch {
      return false;
    }
  }

  function sendJson(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    });
    res.end(payload);
  }

  function logRequest(method, path, outcome, reason) {
    if (requestLog.length >= 200) requestLog.shift();
    requestLog.push(Object.freeze({ method, path, outcome, ...(reason ? { reason } : {}) }));
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 65536) {
          reject(new Error('request body too large'));
          req.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function redirect(res, location) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    res.end();
  }

  function handleAuthorize(req, res, url) {
    const path = url.pathname;
    const params = url.searchParams;
    const reject = (reason) => {
      logRequest('GET', path, 'rejected', reason);
      sendJson(res, 400, { error: 'invalid_request', error_description: reason });
    };
    if (params.get('client_id') !== clientId) return reject('client_id');
    if (params.get('redirect_uri') !== redirectUri) return reject('redirect_uri');
    if (params.get('response_type') !== 'code') return reject('response_type');
    if (params.get('access_type') === 'offline') return reject('offline_access_not_allowed');
    const scopes = (params.get('scope') || '').split(/\s+/).filter(Boolean);
    if (scopes.includes('offline_access')) return reject('offline_access_not_allowed');
    const scopeSet = new Set(scopes);
    if (scopeSet.size !== 3 || !GOOGLE_OIDC.scopes.every((scope) => scopeSet.has(scope))) return reject('scope');
    if (params.get('code_challenge_method') !== 'S256') return reject('code_challenge_method');
    if (!isValidPkceS256Challenge(params.get('code_challenge'))) return reject('code_challenge');
    const state = params.get('state');
    const nonce = params.get('nonce');
    if (!state || state.length > 512) return reject('state');
    if (!nonce || nonce.length > 512) return reject('nonce');

    let user = testUsers[0];
    const rawIndex = params.get('test_user');
    if (rawIndex !== null) {
      const index = Number(rawIndex);
      if (!Number.isInteger(index) || !testUsers[index]) return reject('test_user');
      user = testUsers[index];
    } else if (params.get('login_hint')) {
      const hint = params.get('login_hint').toLowerCase();
      const found = testUsers.find((candidate) => typeof candidate.email === 'string' && candidate.email.toLowerCase() === hint);
      if (found) user = found;
    }

    const back = new URL(redirectUri);
    if (params.get('test_deny') === '1') {
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('state', state);
      logRequest('GET', path, 'denied');
      return redirect(res, back.toString());
    }
    const code = `testcode_${randomBytes(18).toString('base64url')}`;
    codes.set(code, {
      user,
      nonce,
      codeChallenge: params.get('code_challenge'),
      expiresAt: nowMs() + codeTtlMs,
      used: false,
    });
    back.searchParams.set('code', code);
    back.searchParams.set('state', state);
    back.searchParams.set('scope', 'openid email profile');
    logRequest('GET', path, 'code_issued');
    return redirect(res, back.toString());
  }

  async function handleToken(req, res, url) {
    const path = url.pathname;
    const reject = (reason) => {
      logRequest('POST', path, 'rejected', reason);
      sendJson(res, 400, { error: 'invalid_grant', error_description: reason });
    };
    const rawBody = await readBody(req);
    const form = new URLSearchParams(rawBody);
    if (form.get('grant_type') !== 'authorization_code') {
      logRequest('POST', path, 'rejected', 'grant_type');
      return sendJson(res, 400, { error: 'unsupported_grant_type' });
    }
    if (form.get('client_id') !== clientId) return reject('client_id');
    if (form.get('redirect_uri') !== redirectUri) return reject('redirect_uri');
    if (clientSecret !== null && form.get('client_secret') !== clientSecret) return reject('client_secret');
    const code = form.get('code') || '';
    const entry = codes.get(code);
    if (!entry || entry.used) return reject('code');
    entry.used = true; // authorization codes are single-use even when PKCE fails
    if (entry.expiresAt <= nowMs()) return reject('code_expired');
    if (!verifyPkceS256(form.get('code_verifier') || '', entry.codeChallenge)) return reject('code_verifier');

    const seconds = Math.floor(nowMs() / 1000);
    const idToken = signTestIdToken({
      iss: issuer,
      aud: clientId,
      sub: entry.user.sub,
      email: entry.user.email,
      email_verified: entry.user.email_verified,
      name: entry.user.name,
      picture: entry.user.picture,
      nonce: entry.nonce,
      iat: seconds,
      exp: seconds + Math.floor(idTokenTtlMs / 1000),
    });
    logRequest('POST', path, 'token_issued');
    return sendJson(res, 200, {
      access_token: `test-only-access-${randomBytes(12).toString('base64url')}`,
      expires_in: Math.floor(idTokenTtlMs / 1000),
      token_type: 'Bearer',
      scope: 'openid email profile',
      id_token: idToken,
    });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    Promise.resolve()
      .then(async () => {
        if (req.method === 'GET' && url.pathname === '/o/oauth2/v2/auth') return handleAuthorize(req, res, url);
        if (req.method === 'POST' && url.pathname === '/token') return handleToken(req, res, url);
        if (req.method === 'GET' && url.pathname === '/jwks') {
          const { kty, n, e } = publicJwk;
          return sendJson(res, 200, { keys: [{ kty, n, e, use: 'sig', alg: 'RS256', kid }] });
        }
        sendJson(res, 404, { error: 'not_found' });
      })
      .catch(() => {
        try {
          sendJson(res, 400, { error: 'invalid_request' });
        } catch {
          /* response already sent or socket closed */
        }
      });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') fail('invalid_config', 'test identity provider failed to bind loopback');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  let closing = null;
  const close = () => {
    if (!closing) {
      closing = new Promise((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    return closing;
  };

  return Object.freeze({
    testOnly: true,
    baseUrl,
    port: address.port,
    clientId,
    redirectUri,
    issuer,
    authorizationEndpoint: `${baseUrl}/o/oauth2/v2/auth`,
    tokenEndpoint: `${baseUrl}/token`,
    jwksUri: `${baseUrl}/jwks`,
    verifySignature,
    signTestIdToken,
    requestLog: () => requestLog.map((entry) => ({ ...entry })),
    close,
  });
}

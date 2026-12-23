// shall-plugins / V6.5 §6 — credential-gated connection lifecycle backend.
//
// Reusable across providers. The lifecycle owns:
//   * per-user / per-workspace account connection records (independent of any
//     plugin enablement flag; the lifecycle never reads enablement);
//   * a browser authorization attempt bound to PKCE(S256) + state + nonce, the
//     provider flow, the originating window/route and the active user, with an
//     expiry and strict single use;
//   * verification of account identity + granted scopes through an injected
//     provider hook — a callback alone NEVER marks an account Connected;
//   * "Connected" / "Connected · Limited" status derived only from a verified
//     identity plus at least one useful capability;
//   * multiple accounts per provider and a default account per
//     (userKey, workspaceId, providerId) scope;
//   * disconnect that deletes the local credential and returns revocation
//     instructions;
//   * refresh dedup (one in-flight refresh per connection) and expiry handling;
//   * a redacted audit trail (no codes, tokens, verifiers, state or nonces).
//
// Credentials only ever cross into an injected secure credential vault
// (see secure-store-contract.js). Connection records, results and audit events
// carry no secret material.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { redactSecrets } from './adapter-contract.js';
import { assertCredentialVault, createCredentialVault } from './secure-store-contract.js';

export const CONNECTION_API_VERSION = '1';
export const CONNECTION_CONTRACT_VERSION = '1.0.0';
// Version of the safe metadata export (exportState / hydrateState). Unknown
// versions are refused fail-safe on hydrate.
export const CONNECTION_STATE_VERSION = 1;

export const CONNECTION_STATUS = Object.freeze({
  CONNECTED: 'Connected',
  LIMITED: 'Connected · Limited',
  RECONNECT_REQUIRED: 'Reconnect required',
  DISCONNECTED: 'Disconnected',
});

export const CONNECTION_ERROR_CODES = Object.freeze({
  CONFIGURATION_REQUIRED: 'configuration_required',
  INVALID_REQUEST: 'invalid_request',
  UNKNOWN_PROVIDER: 'unknown_provider',
  MISSING_STATE: 'missing_state',
  STATE_MISMATCH: 'state_mismatch',
  ATTEMPT_EXPIRED: 'attempt_expired',
  ATTEMPT_REPLAYED: 'attempt_replayed',
  PROVIDER_MISMATCH: 'provider_mismatch',
  CALLBACK_MISMATCH: 'callback_mismatch',
  RETURN_TARGET_MISMATCH: 'return_target_mismatch',
  USER_SWITCHED: 'user_switched',
  AUTHORIZATION_DENIED: 'authorization_denied',
  AUTHORIZATION_FAILED: 'authorization_failed',
  IDENTITY_UNVERIFIED: 'identity_unverified',
  SCOPES_UNVERIFIED: 'scopes_unverified',
  NO_USEFUL_CAPABILITY: 'no_useful_capability',
  CREDENTIAL_MISSING: 'credential_missing',
  STORAGE_FAILED: 'storage_failed',
  NOT_FOUND: 'not_found',
  NOT_CONNECTED: 'not_connected',
  RECONNECT_REQUIRED: 'reconnect_required',
  CREDENTIAL_EXPIRED: 'credential_expired',
  REFRESH_FAILED: 'refresh_failed',
  OPERATION_FAILED: 'operation_failed',
});

/** Typed lifecycle error. Messages never interpolate provider/backend errors or values. */
export class ConnectionError extends Error {
  constructor(code, message, { remedy = null, retryable = false, details = null } = {}) {
    super(String(message ?? code));
    this.name = 'ConnectionError';
    this.code = code;
    this.remedy = remedy == null ? null : String(remedy).slice(0, 400);
    this.retryable = Boolean(retryable);
    this.details = details ?? null;
  }
}

function failOutcome(code, message, { remedy = null, retryable = false, details = null } = {}) {
  return {
    ok: false,
    error: {
      code,
      message: String(message ?? code).slice(0, 500),
      remedy: remedy == null ? null : String(remedy).slice(0, 400),
      retryable: Boolean(retryable),
      details: details ?? null,
    },
  };
}

function safeCauseCode(error) {
  for (const candidate of [error && error.code, error && error.name]) {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(candidate)) return candidate;
  }
  return 'error';
}

function outcomeFromError(error) {
  if (error instanceof ConnectionError) {
    return failOutcome(error.code, error.message, { remedy: error.remedy, retryable: error.retryable, details: error.details });
  }
  return failOutcome(CONNECTION_ERROR_CODES.OPERATION_FAILED, 'The connection operation failed before completing.', {
    remedy: 'Retry; if the problem persists, reconnect the account.',
    details: { causeCode: safeCauseCode(error) },
  });
}

function invalid(message) {
  throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, message, { remedy: 'Fix the request arguments and retry.' });
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
const CAPABILITY_ID = /^[a-z][a-z0-9._-]{1,63}$/;
const SCOPE_TOKEN = /^[\x21-\x7e]{1,512}$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function requireText(value, name, max = 200) {
  if (typeof value !== 'string') invalid(`${name} must be a non-empty string.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) {
    invalid(`${name} must be a non-empty string of at most ${max} characters without control characters.`);
  }
  return trimmed;
}

function normalizeScopeList(value, name, { allowEmpty = false } = {}) {
  if (!Array.isArray(value) || value.length > 100 || (!allowEmpty && value.length === 0)) {
    invalid(`${name} must be ${allowEmpty ? 'an array' : 'a non-empty array'} of at most 100 scope tokens.`);
  }
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !SCOPE_TOKEN.test(entry)) {
      invalid(`${name} entries must be scope tokens without whitespace (1–512 printable characters).`);
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

function isLoopbackHost(hostname) {
  const h = String(hostname).toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function validateHttpUrl(value, label, { allowLoopbackHttp = true, allowQuery = true, allowHash = false } = {}) {
  if (typeof value !== 'string' || !value) invalid(`${label} must be an absolute URL.`);
  let url;
  try {
    url = new URL(value);
  } catch {
    invalid(`${label} must be an absolute URL.`);
  }
  if (url.username || url.password) invalid(`${label} must not embed credentials.`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowLoopbackHttp && isLoopbackHost(url.hostname))) {
    invalid(`${label} must use https (http is allowed only for loopback endpoints).`);
  }
  if (url.hash && !allowHash) invalid(`${label} must not contain a fragment.`);
  if (!allowQuery && url.search) invalid(`${label} must not contain a query string.`);
  return url;
}

function normalizeIssuer(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Provider flow configuration (placeholders contain no secrets)
// ---------------------------------------------------------------------------

const FLOW_KEYS = new Set([
  'providerId', 'displayName', 'protocol', 'authorizationEndpoint', 'tokenEndpoint',
  'clientId', 'redirectUri', 'pkce', 'nonce', 'scopes', 'capabilities', 'scopeParameter',
  'scopeSeparator', 'extraAuthorizationParams', 'issuer', 'revocationUrl', 'revocationInstructions',
  'configured',
]);

const FORBIDDEN_FLOW_KEYS = new Set([
  'clientSecret', 'client_secret', 'secret', 'clientSecretValue', 'accessToken', 'refreshToken',
  'idToken', 'password', 'privateKey', 'private_key', 'apiKey', 'api_key', 'authorizationHeader',
  'headers', 'codeVerifier', 'code_verifier',
]);

const RESERVED_AUTH_PARAMS = new Set([
  'response_type', 'client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'scope',
]);

const SECRET_AUTH_PARAM = /(^|_)(secret|password|private_?key|access_?token|refresh_?token|id_?token|api_?key|authorization)(_|$)/i;

/**
 * Validate + normalise a provider OAuth flow configuration. This is a public
 * PKCE client configuration only: any embedded client secret / token field is
 * refused outright.
 */
export function defineProviderFlow(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('A provider flow must be an object.');
  for (const key of Object.keys(input)) {
    if (!FLOW_KEYS.has(key)) {
      if (FORBIDDEN_FLOW_KEYS.has(key)) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, `Provider flow must not contain a client secret or token ("${key}"). PKCE public clients keep no secret in flow config.`, { remedy: 'Remove the secret field; secrets belong only in the OS keychain after verification.' });
      }
      invalid(`Unknown provider flow field "${key}".`);
    }
  }
  const providerId = String(input.providerId ?? '');
  if (!SLUG.test(providerId)) invalid('providerId must be a lowercase slug (2–63 chars: a-z, 0-9, hyphen).');
  const displayName = requireText(input.displayName, 'displayName', 120);
  const authorizationEndpoint = validateHttpUrl(input.authorizationEndpoint, 'authorizationEndpoint').href;
  const tokenEndpoint = validateHttpUrl(input.tokenEndpoint, 'tokenEndpoint').href;

  let clientId = '';
  if (input.clientId !== undefined && input.clientId !== null) {
    if (typeof input.clientId !== 'string') invalid('clientId must be a string.');
    clientId = input.clientId.trim();
    if (clientId && (clientId.length > 256 || /\s/.test(clientId) || CONTROL.test(clientId))) {
      invalid('clientId must be a public client identifier of at most 256 non-space characters.');
    }
  }
  let redirectUri = '';
  if (input.redirectUri !== undefined && input.redirectUri !== null) {
    if (typeof input.redirectUri !== 'string') invalid('redirectUri must be a string.');
    redirectUri = input.redirectUri.trim();
    if (redirectUri) redirectUri = validateHttpUrl(redirectUri, 'redirectUri', { allowLoopbackHttp: true }).href;
  }

  const pkce = input.pkce ?? { method: 'S256' };
  if (!pkce || typeof pkce !== 'object' || pkce.method !== 'S256') {
    invalid('pkce.method must be "S256"; plain or missing PKCE is not accepted.');
  }
  const nonce = input.nonce ?? {};
  const nonceRequired = nonce && typeof nonce === 'object' && nonce.required === true;

  const scopeParameter = input.scopeParameter ?? 'scope';
  if (scopeParameter !== 'scope' && scopeParameter !== 'user_scope') invalid('scopeParameter must be "scope" or "user_scope".');
  const scopeSeparator = input.scopeSeparator ?? ' ';
  if (scopeSeparator !== ' ' && scopeSeparator !== ',') invalid('scopeSeparator must be a single space or a comma.');

  const scopesInput = input.scopes;
  if (!scopesInput || typeof scopesInput !== 'object' || Array.isArray(scopesInput)) invalid('scopes must be an object with requested and required lists.');
  const requested = normalizeScopeList(scopesInput.requested, 'scopes.requested');
  // A flow does not have to mark any scope as required: omitted or empty
  // `required` is valid and normalizes to []. Non-empty lists keep exactly the
  // same validation as requested scopes (tokens, length, membership).
  const required = scopesInput.required === undefined
    ? []
    : normalizeScopeList(scopesInput.required, 'scopes.required', { allowEmpty: true });
  for (const scope of required) {
    if (!requested.includes(scope)) invalid(`scopes.required entry "${scope}" must also be listed in scopes.requested.`);
  }

  if (!Array.isArray(input.capabilities) || input.capabilities.length === 0 || input.capabilities.length > 50) {
    invalid('capabilities must declare at least one useful capability.');
  }
  const seenCapabilities = new Set();
  const capabilities = input.capabilities.map((capability, index) => {
    if (!capability || typeof capability !== 'object') invalid(`capabilities[${index}] must be an object.`);
    const id = String(capability.id ?? '');
    if (!CAPABILITY_ID.test(id)) invalid(`capabilities[${index}].id must be a lowercase capability slug.`);
    if (seenCapabilities.has(id)) invalid(`Duplicate capability id "${id}".`);
    seenCapabilities.add(id);
    const title = requireText(capability.title, `capabilities[${index}].title`, 200);
    const requiresScopes = normalizeScopeList(capability.requiresScopes, `capabilities[${index}].requiresScopes`);
    for (const scope of requiresScopes) {
      if (!requested.includes(scope)) invalid(`capabilities[${index}] requires scope "${scope}" that is not in scopes.requested.`);
    }
    return { id, title, requiresScopes };
  });

  const extraAuthorizationParams = {};
  const extra = input.extraAuthorizationParams ?? {};
  if (typeof extra !== 'object' || Array.isArray(extra) || extra === null) invalid('extraAuthorizationParams must be a plain object of string values.');
  const extraKeys = Object.keys(extra);
  if (extraKeys.length > 20) invalid('extraAuthorizationParams may contain at most 20 entries.');
  for (const key of extraKeys) {
    if (!PARAM_KEY.test(key)) invalid(`extraAuthorizationParams key "${key}" is not a valid parameter name.`);
    if (RESERVED_AUTH_PARAMS.has(key)) invalid(`extraAuthorizationParams must not override the reserved parameter "${key}".`);
    if (SECRET_AUTH_PARAM.test(key)) invalid(`extraAuthorizationParams must not carry secret-like parameter "${key}".`);
    const value = extra[key];
    if (typeof value !== 'string' || value.length > 500 || CONTROL.test(value)) {
      invalid(`extraAuthorizationParams["${key}"] must be a string of at most 500 characters without control characters.`);
    }
    extraAuthorizationParams[key] = value;
  }

  let issuer = null;
  if (input.issuer !== undefined && input.issuer !== null && input.issuer !== '') {
    if (typeof input.issuer !== 'string') invalid('issuer must be a string URL.');
    const url = validateHttpUrl(input.issuer, 'issuer', { allowLoopbackHttp: false, allowQuery: false });
    issuer = input.issuer.trim();
    void url;
  }

  let revocationUrl = null;
  if (input.revocationUrl !== undefined && input.revocationUrl !== null && input.revocationUrl !== '') {
    revocationUrl = validateHttpUrl(input.revocationUrl, 'revocationUrl', { allowLoopbackHttp: false, allowHash: true }).href;
  }
  let revocationInstructions = null;
  if (input.revocationInstructions !== undefined && input.revocationInstructions !== null) {
    if (typeof input.revocationInstructions !== 'string' || input.revocationInstructions.length > 500 || CONTROL.test(input.revocationInstructions)) {
      invalid('revocationInstructions must be a string of at most 500 characters without control characters.');
    }
    revocationInstructions = input.revocationInstructions.trim() || null;
  }
  if (!revocationInstructions) {
    revocationInstructions = `Open the ${displayName} account settings and revoke this app's access, then disconnect it here.`;
  }

  const flow = {
    providerId,
    displayName,
    protocol: 'oauth2-authorization-code',
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    redirectUri,
    pkce: { method: 'S256', required: true },
    nonce: { required: nonceRequired },
    scopes: { requested, required },
    capabilities,
    scopeParameter,
    scopeSeparator,
    extraAuthorizationParams,
    issuer,
    revocationUrl,
    revocationInstructions,
    configured: Boolean(clientId && redirectUri),
  };
  return deepFreeze(flow);
}

/**
 * Fill the two public placeholders of a flow (clientId, redirectUri). Only
 * those two fields are accepted; a client secret is never allowed here.
 */
export function configureProviderFlow(flow, patch = {}) {
  if (!flow || typeof flow !== 'object') invalid('configureProviderFlow requires a defined provider flow.');
  if (!patch || typeof patch !== 'object') invalid('configureProviderFlow patch must be an object.');
  for (const key of Object.keys(patch)) {
    if (key !== 'clientId' && key !== 'redirectUri') {
      throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, `configureProviderFlow only accepts the public clientId and redirectUri (got "${key}"); secrets stay in the OS keychain.`, { remedy: 'Remove secret fields from flow configuration.' });
    }
  }
  return defineProviderFlow({ ...flow, ...patch });
}

function placeholder(definition) {
  return defineProviderFlow({ ...definition, clientId: '', redirectUri: '' });
}

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://myaccount.google.com/permissions';
const GOOGLE_REVOKE_TEXT = 'Open your Google Account, Security, Third-party apps with account access, and remove access for this app.';

/**
 * Provider-specific flow placeholders. Every row is a valid S256-PKCE OAuth
 * authorization-code flow with blank public clientId/redirectUri — the host
 * fills those in (`configureProviderFlow`) and registers the matching
 * `verifyAuthorization` / `refreshCredential` hooks. No secrets are present.
 */
export const PROVIDER_FLOW_CONFIGS = deepFreeze({
  github: placeholder({
    providerId: 'github',
    displayName: 'GitHub',
    authorizationEndpoint: 'https://github.com/login/oauth/authorize',
    tokenEndpoint: 'https://github.com/login/oauth/access_token',
    nonce: { required: false },
    scopes: { requested: ['read:user', 'repo:status', 'checks:read', 'pull_requests:read'], required: ['read:user'] },
    capabilities: [
      { id: 'account.read', title: 'Read your GitHub profile', requiresScopes: ['read:user'] },
      { id: 'repos.read', title: 'Read repository status', requiresScopes: ['repo:status'] },
      { id: 'checks.read', title: 'Read check runs', requiresScopes: ['checks:read'] },
      { id: 'pulls.read', title: 'Read pull requests', requiresScopes: ['pull_requests:read'] },
    ],
    revocationUrl: 'https://github.com/settings/applications',
    revocationInstructions: 'Open GitHub Settings, Applications, Authorized OAuth Apps and revoke access for this app.',
  }),
  gitlab: placeholder({
    providerId: 'gitlab',
    displayName: 'GitLab',
    authorizationEndpoint: 'https://gitlab.com/oauth/authorize',
    tokenEndpoint: 'https://gitlab.com/oauth/token',
    nonce: { required: false },
    scopes: { requested: ['read_user', 'read_api'], required: ['read_user'] },
    capabilities: [
      { id: 'account.read', title: 'Read your GitLab profile', requiresScopes: ['read_user'] },
      { id: 'projects.read', title: 'Read GitLab projects and pipelines', requiresScopes: ['read_api'] },
    ],
    revocationUrl: 'https://gitlab.com/-/user_settings/applications',
    revocationInstructions: 'Open GitLab Edit profile, Applications, and revoke access for this app.',
  }),
  slack: placeholder({
    providerId: 'slack',
    displayName: 'Slack',
    authorizationEndpoint: 'https://slack.com/oauth/v2/authorize',
    tokenEndpoint: 'https://slack.com/api/oauth.v2.access',
    scopeParameter: 'user_scope',
    scopeSeparator: ',',
    nonce: { required: false },
    scopes: { requested: ['channels:read', 'groups:read', 'channels:history', 'search:read'], required: ['channels:read'] },
    capabilities: [
      { id: 'channels.read', title: 'Read the public channel list', requiresScopes: ['channels:read'] },
      { id: 'groups.read', title: 'Read the private channel list', requiresScopes: ['groups:read'] },
      { id: 'messages.read', title: 'Read channel message history', requiresScopes: ['channels:history'] },
      { id: 'search.read', title: 'Search messages', requiresScopes: ['search:read'] },
    ],
    revocationUrl: 'https://api.slack.com/docs/oauth#revoking',
    revocationInstructions: 'Open Slack Settings, Connected accounts and revoke the app (or call auth.revoke with the stored token).',
  }),
  dropbox: placeholder({
    providerId: 'dropbox',
    displayName: 'Dropbox',
    authorizationEndpoint: 'https://www.dropbox.com/oauth2/authorize',
    tokenEndpoint: 'https://api.dropboxapi.com/oauth2/token',
    extraAuthorizationParams: { token_access_type: 'offline' },
    nonce: { required: false },
    scopes: { requested: ['account_info.read', 'files.metadata.read'], required: ['account_info.read'] },
    capabilities: [
      { id: 'account.read', title: 'Read your Dropbox account info', requiresScopes: ['account_info.read'] },
      { id: 'files.metadata.read', title: 'Read Dropbox file and folder metadata', requiresScopes: ['files.metadata.read'] },
    ],
    revocationUrl: 'https://www.dropbox.com/account/connected_apps',
    revocationInstructions: 'Open Dropbox Settings, Connected apps, and remove access for this app.',
  }),
  linear: placeholder({
    providerId: 'linear',
    displayName: 'Linear',
    authorizationEndpoint: 'https://linear.app/oauth/authorize',
    tokenEndpoint: 'https://api.linear.app/oauth/token',
    extraAuthorizationParams: { prompt: 'consent' },
    nonce: { required: false },
    scopes: { requested: ['read'], required: ['read'] },
    capabilities: [
      { id: 'issues.read', title: 'Read Linear issues and teams', requiresScopes: ['read'] },
    ],
    revocationUrl: 'https://linear.app/settings/api',
    revocationInstructions: 'Open Linear Settings, API, and revoke the application access.',
  }),
  gmail: placeholder({
    providerId: 'gmail',
    displayName: 'Gmail',
    authorizationEndpoint: GOOGLE_AUTH,
    tokenEndpoint: GOOGLE_TOKEN,
    issuer: 'https://accounts.google.com',
    extraAuthorizationParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    nonce: { required: true },
    scopes: { requested: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.metadata'], required: ['https://www.googleapis.com/auth/gmail.metadata'] },
    capabilities: [
      { id: 'gmail.metadata.read', title: 'Read Gmail message metadata (no bodies)', requiresScopes: ['https://www.googleapis.com/auth/gmail.metadata'] },
    ],
    revocationUrl: GOOGLE_REVOKE,
    revocationInstructions: GOOGLE_REVOKE_TEXT,
  }),
  'google-drive': placeholder({
    providerId: 'google-drive',
    displayName: 'Google Drive',
    authorizationEndpoint: GOOGLE_AUTH,
    tokenEndpoint: GOOGLE_TOKEN,
    issuer: 'https://accounts.google.com',
    extraAuthorizationParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    nonce: { required: true },
    scopes: { requested: ['openid', 'email', 'https://www.googleapis.com/auth/drive.metadata.readonly'], required: ['https://www.googleapis.com/auth/drive.metadata.readonly'] },
    capabilities: [
      { id: 'drive.metadata.read', title: 'Read Google Drive file metadata', requiresScopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'] },
    ],
    revocationUrl: GOOGLE_REVOKE,
    revocationInstructions: GOOGLE_REVOKE_TEXT,
  }),
  onedrive: placeholder({
    providerId: 'onedrive',
    displayName: 'OneDrive',
    authorizationEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    extraAuthorizationParams: { response_mode: 'query' },
    nonce: { required: true },
    scopes: { requested: ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Files.Read'], required: ['User.Read', 'Files.Read'] },
    capabilities: [
      { id: 'account.read', title: 'Read your Microsoft profile', requiresScopes: ['User.Read'] },
      { id: 'files.read', title: 'Read OneDrive files', requiresScopes: ['Files.Read'] },
    ],
    revocationUrl: 'https://myapps.microsoft.com',
    revocationInstructions: 'Open your Microsoft account Privacy, Apps and services, and remove access for this app.',
  }),
});

// ---------------------------------------------------------------------------
// PKCE / authorization URL helpers
// ---------------------------------------------------------------------------

/** RFC 7636 S256 challenge: BASE64URL(SHA-256(ASCII(verifier))). */
export function pkceChallengeS256(verifier) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'PKCE verifier must be 43–128 unreserved characters ([A-Za-z0-9-._~]).');
  }
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** 256-bit random verifier (43 base64url chars) + its S256 challenge. */
export function createPkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  return Object.freeze({ verifier, challenge: pkceChallengeS256(verifier), method: 'S256' });
}

/** Build the system-browser authorization URL for a configured flow. */
export function buildAuthorizationUrl(flow, { state, nonce, codeChallenge, scopes } = {}) {
  if (!flow || typeof flow !== 'object' || typeof flow.authorizationEndpoint !== 'string') invalid('buildAuthorizationUrl requires a defined provider flow.');
  if (!flow.configured) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.CONFIGURATION_REQUIRED, `${flow.displayName ?? flow.providerId} OAuth flow is not configured (clientId/redirectUri are placeholders).`, {
      remedy: 'Set the public clientId and redirectUri in host configuration; never configure a client secret for this PKCE flow.',
      details: { providerId: flow.providerId ?? null, missing: [!flow.clientId ? 'clientId' : null, !flow.redirectUri ? 'redirectUri' : null].filter(Boolean) },
    });
  }
  const stateValue = requireText(state, 'state', 512);
  const nonceValue = requireText(nonce, 'nonce', 512);
  if (typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) invalid('codeChallenge must be a base64url SHA-256 challenge (43 characters).');
  const scopeList = scopes === undefined ? flow.scopes.requested : normalizeScopeList(scopes, 'scopes');
  const url = new URL(flow.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', flow.clientId);
  url.searchParams.set('redirect_uri', flow.redirectUri);
  url.searchParams.set(flow.scopeParameter ?? 'scope', scopeList.join(flow.scopeSeparator ?? ' '));
  url.searchParams.set('state', stateValue);
  url.searchParams.set('nonce', nonceValue);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  for (const [key, value] of Object.entries(flow.extraAuthorizationParams ?? {})) url.searchParams.set(key, value);
  return url.toString();
}

// ---------------------------------------------------------------------------
// Callback parsing / identity / grant helpers
// ---------------------------------------------------------------------------

function decodeCallbackString(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    return { params: url.searchParams, redirect: { origin: url.origin, pathname: url.pathname } };
  }
  let query = text;
  if (query.startsWith('?') || query.startsWith('#')) query = query.slice(1);
  return { params: new URLSearchParams(query), redirect: null };
}

function parseAuthorizationCallback(callback) {
  if (callback === undefined || callback === null) invalid('callback is required.');
  if (typeof callback === 'string') {
    const decoded = decodeCallbackString(callback);
    if (!decoded) invalid('callback must be a valid redirect URL or query string.');
    const p = decoded.params;
    return {
      redirect: decoded.redirect,
      state: p.get('state') ?? undefined,
      code: p.get('code') ?? undefined,
      error: p.get('error') ?? undefined,
      scope: p.get('scope') ?? undefined,
      iss: p.get('iss') ?? undefined,
    };
  }
  if (typeof callback === 'object' && !Array.isArray(callback)) {
    const pick = (key) => (typeof callback[key] === 'string' ? callback[key] : undefined);
    return { redirect: null, state: pick('state'), code: pick('code'), error: pick('error'), scope: pick('scope'), iss: pick('iss') };
  }
  invalid('callback must be a redirect URL string or a plain {code,state,error,...} object.');
}

function normalizeReturnTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    invalid('returnTarget must identify the originating window and an in-app route.');
  }
  const windowId = requireText(target.windowId, 'returnTarget.windowId', 200);
  const route = target.route === undefined ? '/' : target.route;
  if (typeof route !== 'string' || route.length === 0 || route.length > 1000 || CONTROL.test(route)) {
    invalid('returnTarget.route must be a relative in-app path of at most 1000 characters.');
  }
  if (!route.startsWith('/') || route.startsWith('//') || route.includes('\\')) {
    invalid('returnTarget.route must be a relative in-app path beginning with a single "/".');
  }
  return { windowId, route };
}

function normalizeVerifiedIdentity(identity) {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return null;
  if (typeof identity.subject !== 'string') return null;
  const subject = identity.subject.trim();
  if (!subject || subject.length > 512 || CONTROL.test(subject)) return null;
  const out = { subject };
  for (const field of ['username', 'email', 'displayName']) {
    if (typeof identity[field] === 'string') {
      const value = identity[field].trim();
      if (value && value.length <= 512 && !CONTROL.test(value)) out[field] = value;
    }
  }
  return out;
}

function normalizeGrantedScopes(value) {
  if (!Array.isArray(value) || value.length > 200) return null;
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return null;
    const scope = entry.trim();
    if (!scope || scope.length > 512 || /\s/.test(scope) || CONTROL.test(scope)) return null;
    if (!out.includes(scope)) out.push(scope);
  }
  return out;
}

function epochFrom(value) {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function resolveExpiry(now, sources) {
  // sources: objects inspected in order for `expiresAt` (ISO / epoch ms) or `expiresIn` (seconds).
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    if (source.expiresAt !== undefined && source.expiresAt !== null && source.expiresAt !== '') {
      const ms = epochFrom(source.expiresAt);
      if (ms !== null) return ms;
    }
    if (source.expiresIn !== undefined && source.expiresIn !== null && source.expiresIn !== '') {
      const seconds = Number(source.expiresIn);
      if (Number.isFinite(seconds) && seconds >= 0) return now + Math.floor(seconds * 1000);
    }
  }
  return null;
}

function evaluateGrant(flow, grantedScopes, requestedScopes) {
  const granted = new Set(grantedScopes);
  const requested = requestedScopes ?? flow.scopes.requested;
  const capabilities = flow.capabilities
    .filter((capability) => capability.requiresScopes.every((scope) => granted.has(scope)))
    .map((capability) => ({ id: capability.id, title: capability.title, requiresScopes: [...capability.requiresScopes] }));
  const missingScopes = requested.filter((scope) => !granted.has(scope));
  return { capabilities, missingScopes };
}

function registerAllStrings(target, value, depth = 0) {
  if (depth > 4) return;
  if (typeof value === 'string') {
    if (value.length >= 6) target.add(value);
    return;
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) registerAllStrings(target, child, depth + 1);
  }
}

const DEFAULT_ATTEMPT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_REFRESH_SKEW_MS = 60 * 1000;
const DEFAULT_AUDIT_LIMIT = 500;
const ATTEMPT_RETENTION_MS = 60 * 60 * 1000;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
const ATTEMPT_ID_PATTERN = /^att_[A-Za-z0-9-]{8,64}$/;
const AUDIT_TYPE_PATTERN = /^[a-z][a-z0-9_]{2,60}$/;

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function safeText(value, max = 200) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || CONTROL.test(trimmed)) return null;
  return trimmed;
}

function safeIso(value) {
  const ms = epochFrom(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function safeIsoMs(value) {
  return epochFrom(value);
}

// ---------------------------------------------------------------------------
// Provider callback error normalisation
// ---------------------------------------------------------------------------
// The OAuth callback `error` parameter is caller-controlled text. The RFC 6749
// values are short snake_case codes, but the URL can carry any string -- for
// example a GitHub-shaped token, a Bearer value, a JWT, a URL with embedded
// credentials or a `token=...` pair. Everything passes through this gate
// before it may be returned in `error.details.providerError` or written to the
// audit ring / persisted connection metadata. Harmless provider codes are kept
// because they help diagnosis; credential-shaped or non-code values collapse
// to the generic `provider_error` code, so the untrusted value is never echoed
// or persisted verbatim (SW-382-F1 / SW-399).
const PROVIDER_ERROR_MAX_LENGTH = 80;
const PROVIDER_ERROR_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,80}$/;
const PROVIDER_ERROR_GENERIC = 'provider_error';
// Standard OAuth 2.0 / OIDC / RFC 8628 / RFC 6750 codes are safe by definition
// and are always preserved verbatim (useful for diagnosis + tests).
const PROVIDER_ERROR_SAFE_CODES = new Set([
  'invalid_request', 'unauthorized_client', 'access_denied', 'unsupported_response_type',
  'invalid_scope', 'server_error', 'temporarily_unavailable', 'invalid_client',
  'invalid_grant', 'unsupported_grant_type', 'interaction_required', 'login_required',
  'account_selection_required', 'consent_required', 'invalid_request_uri',
  'invalid_request_object', 'request_not_supported', 'request_uri_not_supported',
  'registration_not_supported', 'authorization_pending', 'slow_down', 'expired_token',
  'invalid_token', 'insufficient_scope',
]);
const PROVIDER_ERROR_SECRET_PATTERNS = Object.freeze([
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{8,}/i,                 // GitHub tokens
  /\bglpat-[A-Za-z0-9_-]{8,}/i,                                  // GitLab tokens
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/i,                               // Slack tokens
  /\b(?:sk|pk|rk)[_-](?:live_|test_|proj[_-])?[A-Za-z0-9_-]{8,}/i, // Stripe / OpenAI-style keys
  /\bAKIA[0-9A-Z]{16}\b/,                                        // AWS access key id
  /\bAIza[0-9A-Za-z_-]{20,}\b/,                                  // Google API key
  /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/i,                           // Bearer credentials
  /eyJ[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*/,        // JWT header.payload.signature
  /\b(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|client[_-]?secret|password|passwd|secret|authorization)\s*[=:]\s*\S+/i,
  /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]*@/i,                 // scheme://user:password@host
  /[a-z][a-z0-9+.-]*:\/\/[^\s]*[?&][^=&\s]*(?:token|key|secret|auth|signature|password)[^=&\s]*=[^&\s]+/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
]);

function looksLikeCredentialShapedProviderError(value) {
  for (const pattern of PROVIDER_ERROR_SECRET_PATTERNS) if (pattern.test(value)) return true;
  // A long opaque blob is token-shaped even without a known vendor prefix.
  // Short snake_case provider codes (temporarily_unavailable, access_denied,
  // server_error, ...) stay below this heuristic and are preserved.
  if (value.length >= 24 && !/[_.:-]/.test(value)) return true;
  if (value.length >= 32) return true;
  return false;
}

/**
 * Return a safe provider error code. Any non-string, over-long, non-code or
 * credential-shaped value becomes the generic `provider_error`; a harmless
 * code such as `temporarily_unavailable` is returned unchanged.
 */
export function sanitizeProviderError(value) {
  if (typeof value !== 'string') return PROVIDER_ERROR_GENERIC;
  const candidate = value.trim();
  if (!candidate || candidate.length > PROVIDER_ERROR_MAX_LENGTH) return PROVIDER_ERROR_GENERIC;
  if (PROVIDER_ERROR_SAFE_CODES.has(candidate.toLowerCase()) && PROVIDER_ERROR_CODE_PATTERN.test(candidate)) return candidate;
  if (looksLikeCredentialShapedProviderError(candidate)) return PROVIDER_ERROR_GENERIC;
  if (!PROVIDER_ERROR_CODE_PATTERN.test(candidate)) return PROVIDER_ERROR_GENERIC;
  return candidate;
}

// Fields that may legitimately appear on a redacted audit event. Anything else
// (a hand-edited or malicious file could carry an `accessToken`) is dropped.
const AUDIT_FIELDS = new Set([
  'seq', 'at', 'type', 'providerId', 'userKey', 'workspaceId', 'attemptId', 'windowId',
  'expiresAt', 'reason', 'missing', 'causeCode', 'connectionId', 'accountSubject',
  'capabilityIds', 'missingScopes', 'grantedScopes', 'providerError', 'status',
  'previousConnectionId', 'localCredentialRemoved', 'permanent',
]);

function isHookMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'function');
}

function hookFor(hook, providerId) {
  if (typeof hook === 'function') return hook;
  if (hook && typeof hook === 'object' && typeof hook[providerId] === 'function') return hook[providerId];
  return null;
}

/**
 * Create a connection lifecycle.
 *
 * @param {object} options
 * @param {object[]} [options.flows]           defined provider flows (see defineProviderFlow / PROVIDER_FLOW_CONFIGS)
 * @param {object} [options.vault]             injected secure credential vault (see secure-store-contract.js)
 * @param {object} [options.store]             raw credential backend {get,set,delete}; wrapped in a vault when `vault` is absent
 * @param {() => number|Date} [options.now]    injectable clock (ms epoch or Date)
 * @param {Function|object} options.verifyAuthorization  async ({code, codeVerifier, nonce, flow, ...}) => {identity, grantedScopes, credentials, expiresAt?, expiresIn?}
 * @param {Function|object} [options.refreshCredential]  async ({providerId, flow, connectionId, account, credential, ...}) => {credentials, grantedScopes?, expiresAt?, expiresIn?}
 * @param {Function} [options.resolveActiveUser] async ({windowId, providerId, userKey, workspaceId}) => active user key (else pass activeUserKey to completeAuthorization)
 * @param {number} [options.attemptTtlMs]      authorization attempt TTL (10s–30min, default 10min)
 * @param {number} [options.refreshSkewMs]     refresh this long before credential expiry (default 60s)
 * @param {number} [options.auditLimit]        ring-buffer size for the redacted audit (default 500)
 */
export function createConnectionLifecycle(options = {}) {
  if (!options || typeof options !== 'object') throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'createConnectionLifecycle requires an options object.');
  const {
    flows = [],
    vault: providedVault = null,
    store = null,
    now: nowFn = null,
    verifyAuthorization,
    refreshCredential = null,
    resolveActiveUser = null,
    attemptTtlMs = DEFAULT_ATTEMPT_TTL_MS,
    refreshSkewMs = DEFAULT_REFRESH_SKEW_MS,
    auditLimit = DEFAULT_AUDIT_LIMIT,
  } = options;

  const vault = providedVault ?? (store ? createCredentialVault({ store }) : null);
  if (!vault) throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'createConnectionLifecycle requires an injected secure credential vault or store.');
  assertCredentialVault(vault);
  if (!Array.isArray(flows)) throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'flows must be an array of defined provider flows.');
  if (!(typeof verifyAuthorization === 'function' || isHookMap(verifyAuthorization))) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'createConnectionLifecycle requires a verifyAuthorization hook: the lifecycle never infers success from a callback alone.');
  }
  if (refreshCredential !== null && !(typeof refreshCredential === 'function' || isHookMap(refreshCredential))) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'refreshCredential must be a function or a providerId-keyed map of functions.');
  }
  if (resolveActiveUser !== null && typeof resolveActiveUser !== 'function') {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'resolveActiveUser must be a function.');
  }
  if (nowFn !== null && typeof nowFn !== 'function') throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'now must be a function returning milliseconds or a Date.');
  if (!Number.isInteger(attemptTtlMs) || attemptTtlMs < 10_000 || attemptTtlMs > 30 * 60 * 1000) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'attemptTtlMs must be an integer between 10000 and 1800000 (30 minutes).');
  }
  if (!Number.isInteger(refreshSkewMs) || refreshSkewMs < 0 || refreshSkewMs > 10 * 60 * 1000) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'refreshSkewMs must be an integer between 0 and 600000.');
  }
  if (!Number.isInteger(auditLimit) || auditLimit < 10 || auditLimit > 5000) {
    throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'auditLimit must be an integer between 10 and 5000.');
  }

  const flowMap = new Map();
  for (const candidate of flows) {
    const flow = defineProviderFlow(candidate);
    if (flowMap.has(flow.providerId)) throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, `Duplicate provider flow "${flow.providerId}".`);
    flowMap.set(flow.providerId, flow);
  }

  const connections = new Map();
  const defaults = new Map();
  const attempts = new Map();
  const stateIndex = new Map();
  const audit = [];
  let auditSeq = 0;
  const secrets = new Set();
  const refreshInFlight = new Map();
  // Bumped whenever a connection's stored credential is replaced or removed so
  // an in-flight refresh that resolves afterwards cannot overwrite newer state.
  const credentialEpoch = new Map();

  function clock() {
    const value = nowFn ? nowFn() : Date.now();
    const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) throw new ConnectionError(CONNECTION_ERROR_CODES.INVALID_REQUEST, 'The injected clock returned an invalid time.');
    return ms;
  }

  const iso = (ms) => new Date(ms).toISOString();
  const defaultKeyOf = (userKey, workspaceId, providerId) => `${userKey}\u0000${workspaceId}\u0000${providerId}`;

  function requireScope(userKey, workspaceId) {
    return {
      userKey: requireText(userKey, 'userKey', 200),
      workspaceId: requireText(workspaceId, 'workspaceId', 200),
    };
  }

  function registerSecret(value) {
    if (typeof value === 'string' && value.length >= 6 && secrets.size < 4096) secrets.add(value);
  }

  function registerSecretsFrom(value) {
    registerAllStrings(secrets, value);
  }

  function recordAudit(type, fields = {}) {
    const entry = { seq: ++auditSeq, at: iso(clock()), type };
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      // Defence in depth: even a future caller that hands over a raw provider
      // value cannot write a credential-shaped providerError to the audit ring
      // (and therefore never to plugin-connections.json).
      if (key === 'providerError') { entry[key] = sanitizeProviderError(value); continue; }
      if (typeof value === 'string') entry[key] = value.slice(0, 300);
      else if (typeof value === 'number' || typeof value === 'boolean' || value === null) entry[key] = value;
      else if (Array.isArray(value)) entry[key] = value.filter((item) => typeof item === 'string').map((item) => item.slice(0, 300)).slice(0, 50);
      else if (typeof value === 'object') entry[key] = redactSecrets(value, [...secrets]);
    }
    if (audit.length >= auditLimit) audit.shift();
    audit.push(entry);
  }

  function isDefault(record) {
    return defaults.get(defaultKeyOf(record.scope.userKey, record.scope.workspaceId, record.providerId)) === record.id;
  }

  function publicRecord(record) {
    const copy = structuredClone(record);
    copy.isDefault = isDefault(record);
    return copy;
  }

  function findScopedConnection(connectionId, userKey, workspaceId) {
    const scope = requireScope(userKey, workspaceId);
    if (typeof connectionId !== 'string' || !connectionId) return null;
    const record = connections.get(connectionId);
    if (!record) return null;
    if (record.scope.userKey !== scope.userKey || record.scope.workspaceId !== scope.workspaceId) return null;
    return record;
  }

  function pruneAttempts(now) {
    for (const [id, attempt] of attempts) {
      if (attempt.expiresAt + ATTEMPT_RETENTION_MS < now) {
        attempts.delete(id);
        const stateHash = attempt.stateHash ?? (typeof attempt.state === 'string' ? sha256Hex(attempt.state) : null);
        if (stateHash && stateIndex.get(stateHash) === id) stateIndex.delete(stateHash);
      }
    }
  }

  function markReconnect(record, errorCode) {
    record.status = CONNECTION_STATUS.RECONNECT_REQUIRED;
    record.needsReconnect = true;
    record.credentialState = 'expired';
    record.errorCode = errorCode;
    record.updatedAt = iso(clock());
  }

  function bumpCredentialEpoch(connectionId) {
    credentialEpoch.set(connectionId, (credentialEpoch.get(connectionId) ?? 0) + 1);
  }

  // -------------------------------------------------------------------------
  // Authorization start
  // -------------------------------------------------------------------------

  async function beginAuthorization(args = {}) {
    try {
      const now = clock();
      pruneAttempts(now);
      const providerId = requireText(args.providerId, 'providerId', 80);
      const scope = requireScope(args.userKey, args.workspaceId);
      const returnTarget = normalizeReturnTarget(args.returnTarget);
      const flow = flowMap.get(providerId);
      if (!flow) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.UNKNOWN_PROVIDER, `No provider flow is registered for "${providerId}".`, {
          remedy: 'Register a provider flow with createConnectionLifecycle({flows}) before connecting.',
        });
      }
      if (!flow.configured) {
        const missing = [!flow.clientId ? 'clientId' : null, !flow.redirectUri ? 'redirectUri' : null].filter(Boolean);
        recordAudit('authorization_blocked', { providerId, userKey: scope.userKey, workspaceId: scope.workspaceId, reason: 'configuration_required', missing });
        throw new ConnectionError(CONNECTION_ERROR_CODES.CONFIGURATION_REQUIRED, `${flow.displayName} OAuth flow is not configured (missing: ${missing.join(', ')}).`, {
          remedy: 'Set the public clientId and loopback redirectUri on the provider flow in host configuration; never configure a client secret for this PKCE flow.',
          details: { providerId, missing },
        });
      }
      const requestedScopes = args.scopes === undefined ? [...flow.scopes.requested] : normalizeScopeList(args.scopes, 'scopes');
      for (const scopeToken of requestedScopes) {
        if (!flow.scopes.requested.includes(scopeToken)) {
          invalid(`Requested scope "${scopeToken}" is not declared by the ${flow.providerId} flow (scope escalation is refused).`);
        }
      }
      const pkce = createPkcePair();
      const state = randomBytes(32).toString('base64url');
      const nonce = randomBytes(32).toString('base64url');
      const expiresAt = now + attemptTtlMs;
      const attemptId = `att_${randomUUID()}`;
      const attempt = {
        id: attemptId,
        providerId,
        userKey: scope.userKey,
        workspaceId: scope.workspaceId,
        returnTarget,
        requestedScopes,
        state,
        // The state index is keyed by the SHA-256 of the state, never by the
        // raw state value. That lets exportState() persist a hash-only attempt
        // index without ever writing the state (or nonce/verifier) to disk.
        stateHash: sha256Hex(state),
        nonce,
        codeVerifier: pkce.verifier,
        codeChallenge: pkce.challenge,
        redirectUri: flow.redirectUri,
        createdAt: now,
        expiresAt,
        status: 'pending',
        consumedAt: null,
        completion: null,
      };
      registerSecret(state);
      registerSecret(nonce);
      registerSecret(pkce.verifier);
      const authorizationUrl = buildAuthorizationUrl(flow, { state, nonce, codeChallenge: pkce.challenge, scopes: requestedScopes });
      attempts.set(attemptId, attempt);
      stateIndex.set(attempt.stateHash, attemptId);
      recordAudit('authorization_started', {
        providerId, userKey: scope.userKey, workspaceId: scope.workspaceId, attemptId,
        windowId: returnTarget.windowId, expiresAt: iso(expiresAt),
      });
      return {
        ok: true,
        attemptId,
        providerId,
        authorizationUrl,
        expiresAt: iso(expiresAt),
        returnTarget: { ...returnTarget },
        requestedScopes: [...requestedScopes],
      };
    } catch (error) {
      return outcomeFromError(error);
    }
  }

  // -------------------------------------------------------------------------
  // Authorization completion (never trusts the callback alone)
  // -------------------------------------------------------------------------

  async function completeAuthorization(args = {}) {
    // Populated once the state resolves to an attempt. Thrown ConnectionErrors
    // below then keep the same safe providerId/returnTarget context as the
    // returned failure outcomes so a caller can always route the user back.
    let attemptContext = null;
    try {
      const now = clock();
      pruneAttempts(now);
      const callback = parseAuthorizationCallback(args.callback);
      if (!callback.state) {
        recordAudit('authorization_rejected', { reason: 'missing_state' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.MISSING_STATE, 'The authorization callback did not include a state value.', {
          remedy: 'Restart the connection from the provider settings; do not reuse an old callback URL.',
        });
      }
      const attemptId = stateIndex.get(sha256Hex(callback.state));
      if (!attemptId) {
        recordAudit('authorization_rejected', { reason: 'state_mismatch' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.STATE_MISMATCH, 'The authorization state does not match any pending attempt.', {
          remedy: 'Restart the connection from the provider settings; do not reuse an old callback URL.',
        });
      }
      const attempt = attempts.get(attemptId);
      const base = { providerId: attempt.providerId, userKey: attempt.userKey, workspaceId: attempt.workspaceId, attemptId: attempt.id };
      const withTarget = (outcome) => ({ ...outcome, providerId: attempt.providerId, returnTarget: { ...attempt.returnTarget } });
      attemptContext = { providerId: attempt.providerId, returnTarget: { ...attempt.returnTarget } };

      // A pending attempt that was hydrated from disk has no state / nonce /
      // PKCE verifier (those are never persisted). It can never be completed;
      // report it as expired once and consume the tombstone.
      if (attempt.status === 'interrupted') {
        attempt.status = 'expired';
        attempt.consumedAt = now;
        attempt.completion = 'interrupted';
        recordAudit('authorization_expired', { ...base, reason: 'interrupted' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.ATTEMPT_EXPIRED, 'This authorization attempt was interrupted before it completed. Start a new connection attempt.', {
          remedy: 'Start a new connection attempt from the provider settings.',
        });
      }
      if (attempt.status !== 'pending') {
        recordAudit('authorization_rejected', { ...base, reason: 'attempt_replayed' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.ATTEMPT_REPLAYED, 'This authorization callback was already used. Start a new connection attempt.', {
          remedy: 'Start a new connection attempt from the provider settings.',
        });
      }
      if (now >= attempt.expiresAt) {
        attempt.status = 'expired';
        attempt.consumedAt = now;
        attempt.completion = 'expired';
        recordAudit('authorization_expired', base);
        throw new ConnectionError(CONNECTION_ERROR_CODES.ATTEMPT_EXPIRED, 'This authorization attempt has expired. Start a new connection attempt.', {
          remedy: 'Start a new connection attempt from the provider settings.',
        });
      }
      const flow = flowMap.get(attempt.providerId);
      if (args.providerId !== undefined && args.providerId !== attempt.providerId) {
        recordAudit('authorization_rejected', { ...base, reason: 'provider_mismatch' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.PROVIDER_MISMATCH, 'The callback was delivered for a different provider than the pending attempt.', {
          remedy: 'Use the callback route bound to the provider that started this attempt.',
        });
      }
      if (callback.redirect) {
        const expected = new URL(flow.redirectUri);
        if (callback.redirect.origin !== expected.origin || callback.redirect.pathname !== expected.pathname) {
          recordAudit('authorization_rejected', { ...base, reason: 'callback_mismatch' });
          throw new ConnectionError(CONNECTION_ERROR_CODES.CALLBACK_MISMATCH, 'The callback URL does not match the redirect URI bound to this authorization attempt.', {
            remedy: 'Deliver the callback to the loopback redirect URI that started the attempt.',
          });
        }
      }
      if (callback.iss && flow.issuer && normalizeIssuer(callback.iss) !== normalizeIssuer(flow.issuer)) {
        recordAudit('authorization_rejected', { ...base, reason: 'issuer_mismatch' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.CALLBACK_MISMATCH, 'The callback issuer does not match the issuer bound to this authorization attempt.', {
          remedy: 'Deliver the callback from the configured identity provider.',
        });
      }
      if (args.windowId !== attempt.returnTarget.windowId) {
        recordAudit('authorization_rejected', { ...base, reason: 'return_target_mismatch' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.RETURN_TARGET_MISMATCH, 'The callback was delivered to a different window than the one that started the authorization.', {
          remedy: 'Complete the connection from the originating window.',
        });
      }

      // Active-user binding: an attempt started by user A is stale once the
      // originating window belongs to user B. Consume it — never let it be
      // replayed later after switching back.
      let activeUserKey;
      if (typeof resolveActiveUser === 'function') {
        try {
          activeUserKey = await resolveActiveUser({
            windowId: args.windowId, providerId: attempt.providerId, userKey: attempt.userKey,
            workspaceId: attempt.workspaceId, attemptId: attempt.id,
          });
        } catch (error) {
          activeUserKey = undefined;
        }
      } else {
        activeUserKey = args.activeUserKey;
      }
      if (typeof activeUserKey !== 'string' || !activeUserKey || activeUserKey !== attempt.userKey) {
        attempt.status = 'stale';
        attempt.consumedAt = now;
        attempt.completion = 'user_switched';
        recordAudit('authorization_rejected', { ...base, reason: 'user_switched' });
        throw new ConnectionError(CONNECTION_ERROR_CODES.USER_SWITCHED, 'The active user changed after this authorization began; the attempt was discarded.', {
          remedy: 'Start a new connection attempt from the current user session.',
        });
      }

      // Single use: consume before any further await.
      attempt.status = 'verifying';
      attempt.consumedAt = now;

      if (callback.error) {
        const providerError = sanitizeProviderError(callback.error);
        if (providerError === 'access_denied') {
          attempt.status = 'denied';
          attempt.completion = 'denied';
          recordAudit('authorization_denied', { ...base, providerError: 'access_denied' });
          return withTarget(failOutcome(CONNECTION_ERROR_CODES.AUTHORIZATION_DENIED, 'Authorization was denied in the browser; no account was connected.', {
            remedy: 'Start a new connection attempt and grant the requested access.',
          }));
        }
        attempt.status = 'failed';
        attempt.completion = 'provider_error';
        recordAudit('authorization_failed', { ...base, reason: 'provider_error', providerError });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED, 'The provider returned an authorization error; no account was connected.', {
          remedy: 'Start a new connection attempt. If the provider reported a configuration problem, check the OAuth client settings.',
          details: { providerError },
        }));
      }
      if (typeof callback.code !== 'string' || callback.code.length === 0) {
        attempt.status = 'failed';
        attempt.completion = 'missing_code';
        recordAudit('authorization_failed', { ...base, reason: 'missing_code' });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED, 'The authorization callback did not include a code; no account was connected.', {
          remedy: 'Start a new connection attempt.',
        }));
      }
      if (callback.code.length > 4096) {
        attempt.status = 'failed';
        attempt.completion = 'invalid_code';
        recordAudit('authorization_failed', { ...base, reason: 'invalid_code' });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED, 'The authorization code in the callback is malformed; no account was connected.', {
          remedy: 'Start a new connection attempt.',
        }));
      }
      registerSecret(callback.code);
      registerSecret(callback.scope);

      const verify = hookFor(verifyAuthorization, attempt.providerId);
      if (typeof verify !== 'function') {
        attempt.status = 'failed';
        attempt.completion = 'no_verifier';
        recordAudit('authorization_failed', { ...base, reason: 'no_verifier' });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED, `No verification hook is registered for "${attempt.providerId}"; no account was connected.`, {
          remedy: 'Register verifyAuthorization for this provider.',
        }));
      }

      let verified;
      try {
        verified = await verify({
          providerId: attempt.providerId,
          flow,
          code: callback.code,
          codeVerifier: attempt.codeVerifier,
          codeChallenge: attempt.codeChallenge,
          redirectUri: flow.redirectUri,
          nonce: attempt.nonce,
          state: attempt.state,
          requestedScopes: [...attempt.requestedScopes],
          callback: { code: callback.code, state: attempt.state, error: null, scope: callback.scope ?? null, iss: callback.iss ?? null },
          now: iso(now),
        });
      } catch (error) {
        attempt.status = 'failed';
        attempt.completion = 'verification_error';
        recordAudit('authorization_verification_failed', { ...base, reason: 'verifier_threw', causeCode: safeCauseCode(error) });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED, 'The provider verification step failed; no account was connected.', {
          remedy: 'Retry the connection. If this persists, check the provider app configuration and the local network.',
          retryable: true,
          details: { stage: 'verify', causeCode: safeCauseCode(error) },
        }));
      }
      if (!verified || typeof verified !== 'object' || Array.isArray(verified)) verified = {};
      registerSecretsFrom(verified && verified.credentials);
      registerSecret(verified && verified.token);
      registerSecretsFrom(verified && verified.tokens);

      const identity = normalizeVerifiedIdentity(verified && verified.identity);
      if (!identity) {
        attempt.status = 'failed';
        attempt.completion = 'identity_unverified';
        recordAudit('authorization_verification_failed', { ...base, reason: 'identity_unverified' });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.IDENTITY_UNVERIFIED, 'The provider did not return a verified account identity; no account was connected.', {
          remedy: 'verifyAuthorization must resolve the account from a verified provider endpoint (profile/userinfo/introspection), never from callback parameters.',
        }));
      }
      const grantedScopes = normalizeGrantedScopes(verified && verified.grantedScopes);
      if (!grantedScopes) {
        attempt.status = 'failed';
        attempt.completion = 'scopes_unverified';
        recordAudit('authorization_verification_failed', { ...base, reason: 'scopes_unverified' });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.SCOPES_UNVERIFIED, 'The verification step did not report the scopes granted to this credential; no account was connected.', {
          remedy: 'verifyAuthorization must report grantedScopes from the token response or token introspection.',
        }));
      }
      const credentialSource = verified && verified.credentials;
      if (!credentialSource || typeof credentialSource !== 'object' || Array.isArray(credentialSource)
        || typeof credentialSource.accessToken !== 'string' || !credentialSource.accessToken.trim()) {
        attempt.status = 'failed';
        attempt.completion = 'credential_missing';
        recordAudit('authorization_verification_failed', { ...base, reason: 'credential_missing' });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.CREDENTIAL_MISSING, 'The verification step did not produce an access credential; no account was connected.', {
          remedy: 'verifyAuthorization must exchange the authorization code (with the PKCE verifier) for a token before reporting success.',
        }));
      }
      const credentials = structuredClone(credentialSource);
      const expiryMs = resolveExpiry(now, [verified, credentials]);
      if (expiryMs !== null) credentials.expiresAt = iso(expiryMs);

      const grant = evaluateGrant(flow, grantedScopes, attempt.requestedScopes);
      if (grant.capabilities.length === 0) {
        attempt.status = 'failed';
        attempt.completion = 'no_useful_capability';
        recordAudit('authorization_verification_failed', { ...base, reason: 'no_useful_capability', grantedScopes: grantedScopes.slice(0, 50) });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.NO_USEFUL_CAPABILITY, 'The account was verified, but it granted no scope that enables a useful capability; no connection was created.', {
          remedy: `Reconnect and grant a scope that enables at least one capability: ${flow.capabilities.map((capability) => capability.id).join(', ')}.`,
          details: { providerId: attempt.providerId, grantedScopes, requiredCapabilityIds: flow.capabilities.map((capability) => capability.id) },
        }));
      }
      const status = grant.missingScopes.length === 0 ? CONNECTION_STATUS.CONNECTED : CONNECTION_STATUS.LIMITED;

      let existing = null;
      for (const record of connections.values()) {
        if (record.providerId === attempt.providerId
          && record.scope.userKey === attempt.userKey
          && record.scope.workspaceId === attempt.workspaceId
          && record.account.subject === identity.subject) {
          existing = record;
          break;
        }
      }
      const connectionId = existing ? existing.id : `conn_${randomUUID()}`;
      try {
        await vault.putSecret(connectionId, credentials);
      } catch (error) {
        attempt.status = 'failed';
        attempt.completion = 'storage_failed';
        recordAudit('authorization_verification_failed', { ...base, reason: 'storage_failed', causeCode: safeCauseCode(error) });
        return withTarget(failOutcome(CONNECTION_ERROR_CODES.STORAGE_FAILED, 'The verified credential could not be stored in the secure credential store; no account was connected.', {
          remedy: 'Check that the OS keychain / secure store is unlocked and available, then retry.',
          retryable: true,
          details: { causeCode: safeCauseCode(error) },
        }));
      }

      const isoNow = iso(now);
      const record = {
        id: connectionId,
        providerId: flow.providerId,
        providerName: flow.displayName,
        scope: { userKey: attempt.userKey, workspaceId: attempt.workspaceId },
        account: identity,
        identityVerified: true,
        identityVerifiedAt: isoNow,
        status,
        requestedScopes: [...attempt.requestedScopes],
        grantedScopes: [...grantedScopes],
        missingScopes: [...grant.missingScopes],
        capabilities: grant.capabilities,
        usefulCapabilityCount: grant.capabilities.length,
        createdAt: existing ? existing.createdAt : isoNow,
        updatedAt: isoNow,
        connectedAt: isoNow,
        credentialPresent: true,
        credentialExpiresAt: expiryMs === null ? null : iso(expiryMs),
        credentialState: 'valid',
        lastRefreshedAt: existing ? existing.lastRefreshedAt : null,
        needsReconnect: false,
        errorCode: null,
        disconnectedAt: null,
      };
      connections.set(connectionId, record);
      bumpCredentialEpoch(connectionId);

      const dkey = defaultKeyOf(attempt.userKey, attempt.workspaceId, attempt.providerId);
      const previousDefault = defaults.get(dkey) ?? null;
      const previousRecord = previousDefault ? connections.get(previousDefault) : null;
      if (!previousRecord || previousRecord.status === CONNECTION_STATUS.DISCONNECTED || previousDefault === connectionId) {
        defaults.set(dkey, connectionId);
      }

      attempt.status = 'completed';
      attempt.completion = status === CONNECTION_STATUS.CONNECTED ? 'connected' : 'limited';
      recordAudit(status === CONNECTION_STATUS.CONNECTED ? 'connection_connected' : 'connection_limited', {
        ...base,
        connectionId,
        accountSubject: identity.subject,
        capabilityIds: grant.capabilities.map((capability) => capability.id),
        missingScopes: grant.missingScopes,
        grantedScopes,
      });
      return { ok: true, status, connection: publicRecord(record), returnTarget: { ...attempt.returnTarget }, providerId: attempt.providerId };
    } catch (error) {
      const outcome = outcomeFromError(error);
      if (!attemptContext || outcome.ok) return outcome;
      return {
        ...outcome,
        providerId: outcome.providerId ?? attemptContext.providerId,
        returnTarget: outcome.returnTarget ?? attemptContext.returnTarget,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Credential access + refresh
  // -------------------------------------------------------------------------

  async function refreshFailure(record, code, message, { remedy, retryable = true, details = null, permanent = false, errorCode = null } = {}) {
    if (permanent) markReconnect(record, errorCode ?? code);
    recordAudit('credential_refresh_failed', {
      providerId: record.providerId,
      userKey: record.scope.userKey,
      workspaceId: record.scope.workspaceId,
      connectionId: record.id,
      causeCode: details && typeof details.causeCode === 'string' ? details.causeCode : code,
      permanent,
    });
    return failOutcome(code, message, { remedy, retryable, details });
  }

  async function performRefresh(record, credential, refresh) {
    const flow = flowMap.get(record.providerId);
    const epochAtStart = credentialEpoch.get(record.id) ?? 0;
    const staleRefresh = () => (credentialEpoch.get(record.id) ?? 0) !== epochAtStart
      || record.status === CONNECTION_STATUS.DISCONNECTED;
    const staleOutcome = () => failOutcome(CONNECTION_ERROR_CODES.NOT_CONNECTED, 'The connection changed while its credential was being refreshed; the stale refresh result was discarded.', {
      remedy: 'Reconnect the account from the provider settings.',
      details: { causeCode: 'stale_refresh' },
    });
    let result;
    try {
      result = await refresh({
        providerId: record.providerId,
        flow,
        connectionId: record.id,
        account: structuredClone(record.account),
        credential: structuredClone(credential),
        requestedScopes: [...record.requestedScopes],
        now: iso(clock()),
      });
    } catch (error) {
      const causeCode = safeCauseCode(error);
      const expiryMs = epochFrom(credential.expiresAt);
      const expired = expiryMs !== null && expiryMs <= clock();
      recordAudit('credential_refresh_failed', {
        providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId,
        connectionId: record.id, causeCode, permanent: false,
      });
      if (expired) markReconnect(record, CONNECTION_ERROR_CODES.REFRESH_FAILED);
      return failOutcome(CONNECTION_ERROR_CODES.REFRESH_FAILED, 'The credential could not be refreshed; the stored credential was left unchanged.', {
        remedy: 'Retry; if the provider revoked the grant, reconnect the account.',
        retryable: true,
        details: { stage: 'refresh', causeCode },
      });
    }
    if (staleRefresh()) return staleOutcome();

    if (!result || typeof result !== 'object' || !result.credentials || typeof result.credentials !== 'object' || Array.isArray(result.credentials)) {
      return refreshFailure(record, CONNECTION_ERROR_CODES.REFRESH_FAILED, 'The refresh hook returned an invalid response; the stored credential was left unchanged.', {
        remedy: 'Fix refreshCredential so it resolves {credentials:{accessToken,...}, grantedScopes?, expiresAt?}.',
        retryable: false,
        details: { stage: 'refresh_validate', causeCode: 'invalid_response' },
      });
    }
    const next = structuredClone(result.credentials);
    if (typeof next.accessToken !== 'string' || !next.accessToken.trim()) {
      return refreshFailure(record, CONNECTION_ERROR_CODES.REFRESH_FAILED, 'The refresh hook did not return an access token; the stored credential was left unchanged.', {
        remedy: 'retry or reconnect the account.', retryable: false, details: { stage: 'refresh_validate', causeCode: 'credential_missing' },
      });
    }
    if (!next.refreshToken && typeof credential.refreshToken === 'string' && credential.refreshToken) next.refreshToken = credential.refreshToken;
    registerSecretsFrom(next);

    if (result.identity !== undefined) {
      const refreshedIdentity = normalizeVerifiedIdentity(result.identity);
      if (!refreshedIdentity || refreshedIdentity.subject !== record.account.subject) {
        return refreshFailure(record, CONNECTION_ERROR_CODES.REFRESH_FAILED, 'The refreshed credential belongs to a different account; the connection now requires reauthorization.', {
          remedy: 'Reconnect the account from the provider settings.', retryable: false, permanent: true, errorCode: 'identity_mismatch',
          details: { stage: 'refresh_identity', causeCode: 'identity_mismatch' },
        });
      }
    }

    let grantedScopes = record.grantedScopes;
    if (result.grantedScopes !== undefined) {
      const normalized = normalizeGrantedScopes(result.grantedScopes);
      if (!normalized) {
        return refreshFailure(record, CONNECTION_ERROR_CODES.REFRESH_FAILED, 'The refresh hook reported invalid granted scopes; the stored credential was left unchanged.', {
          remedy: 'Retry or reconnect the account.', retryable: false,
          details: { stage: 'refresh_validate', causeCode: 'scopes_unverified' },
        });
      }
      grantedScopes = normalized;
    }
    const grant = evaluateGrant(flow, grantedScopes, record.requestedScopes);
    if (grant.capabilities.length === 0) {
      return refreshFailure(record, CONNECTION_ERROR_CODES.REFRESH_FAILED, 'The refreshed credential no longer grants a useful capability; reconnect the account.', {
        remedy: 'Reconnect the account and grant a capability scope.', retryable: false, permanent: true, errorCode: 'no_useful_capability',
        details: { stage: 'refresh_scopes', causeCode: 'no_useful_capability' },
      });
    }
    const expiryMs = resolveExpiry(clock(), [result, next]);
    if (expiryMs !== null) next.expiresAt = iso(expiryMs);
    if (staleRefresh()) return staleOutcome();

    try {
      await vault.putSecret(record.id, next);
    } catch (error) {
      recordAudit('credential_refresh_failed', {
        providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId,
        connectionId: record.id, causeCode: safeCauseCode(error), permanent: false,
      });
      return failOutcome(CONNECTION_ERROR_CODES.STORAGE_FAILED, 'The refreshed credential could not be stored in the secure credential store; the previous credential was left unchanged.', {
        remedy: 'Unlock the OS keychain / secure store and retry.', retryable: true, details: { causeCode: safeCauseCode(error) },
      });
    }
    if (staleRefresh()) {
      // A disconnect ran while putSecret awaited: the delete may have happened
      // before this write, so remove the credential we just stored — but only
      // when this record is still the current, disconnected one. (If the
      // account was reconnected in the meantime the fresh credential stands.)
      if (connections.get(record.id) === record && record.status === CONNECTION_STATUS.DISCONNECTED) {
        try { await vault.removeSecret(record.id); } catch { /* best effort: report the stale outcome anyway */ }
      }
      return staleOutcome();
    }

    const isoNow = iso(clock());
    const status = grant.missingScopes.length === 0 ? CONNECTION_STATUS.CONNECTED : CONNECTION_STATUS.LIMITED;
    record.status = status;
    record.grantedScopes = [...grantedScopes];
    record.missingScopes = [...grant.missingScopes];
    record.capabilities = grant.capabilities;
    record.usefulCapabilityCount = grant.capabilities.length;
    record.needsReconnect = false;
    record.errorCode = null;
    record.credentialState = 'valid';
    record.credentialPresent = true;
    record.credentialExpiresAt = expiryMs === null ? null : iso(expiryMs);
    record.lastRefreshedAt = isoNow;
    record.updatedAt = isoNow;
    recordAudit('credential_refreshed', {
      providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId,
      connectionId: record.id, status, capabilityIds: grant.capabilities.map((capability) => capability.id),
      expiresAt: record.credentialExpiresAt,
    });
    return {
      ok: true,
      credential: structuredClone(next),
      refreshed: true,
      expiringSoon: false,
      expiresAt: record.credentialExpiresAt,
      status: record.status,
      connection: publicRecord(record),
    };
  }

  async function getAccessCredential(args = {}) {
    try {
      const now = clock();
      const record = findScopedConnection(args.connectionId, args.userKey, args.workspaceId);
      if (!record) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.NOT_FOUND, 'No connection was found in this user/workspace scope.', { remedy: 'Refresh the connected accounts list.' });
      }
      if (record.status === CONNECTION_STATUS.DISCONNECTED) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.NOT_CONNECTED, 'This account is disconnected; reconnect it before using its credential.', { remedy: 'Reconnect the account from the provider settings.' });
      }
      if (record.status === CONNECTION_STATUS.RECONNECT_REQUIRED) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.RECONNECT_REQUIRED, 'This connection requires reauthorization before its credential can be used.', { remedy: 'Reconnect the account from the provider settings.' });
      }
      let credential;
      try {
        credential = await vault.getSecret(record.id);
      } catch (error) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.STORAGE_FAILED, 'The secure credential store could not be read; the connection was not used.', {
          remedy: 'Unlock the OS keychain / secure store and retry.', retryable: true,
          details: { causeCode: safeCauseCode(error) },
        });
      }
      if (!credential || typeof credential !== 'object' || typeof credential.accessToken !== 'string' || !credential.accessToken.trim()) {
        markReconnect(record, 'credential_missing');
        record.credentialPresent = false;
        recordAudit('credential_missing', {
          providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId, connectionId: record.id,
        });
        throw new ConnectionError(CONNECTION_ERROR_CODES.CREDENTIAL_MISSING, 'No stored credential was found for this connection; reconnect the account.', { remedy: 'Reconnect the account from the provider settings.' });
      }
      registerSecretsFrom(credential);

      const expiryMs = epochFrom(credential.expiresAt);
      const expiresAt = expiryMs === null ? null : iso(expiryMs);
      const withinSkew = expiryMs !== null && expiryMs - now <= refreshSkewMs;
      if (!withinSkew) {
        return {
          ok: true, credential: structuredClone(credential), refreshed: false, expiringSoon: false,
          expiresAt, status: record.status, connection: publicRecord(record),
        };
      }

      const expiredNow = expiryMs !== null && expiryMs <= now;
      const refresh = hookFor(refreshCredential, record.providerId);
      const canRefresh = typeof refresh === 'function' && typeof credential.refreshToken === 'string' && credential.refreshToken.length > 0;
      if (!canRefresh) {
        if (!expiredNow) {
          return {
            ok: true, credential: structuredClone(credential), refreshed: false, expiringSoon: true, refreshAvailable: false,
            expiresAt, status: record.status, connection: publicRecord(record),
          };
        }
        markReconnect(record, 'credential_expired');
        record.errorCode = 'credential_expired';
        recordAudit('credential_expired', {
          providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId, connectionId: record.id,
        });
        throw new ConnectionError(CONNECTION_ERROR_CODES.CREDENTIAL_EXPIRED, 'The stored credential has expired and cannot be refreshed; reconnect the account.', {
          remedy: 'Reconnect the account from the provider settings.',
        });
      }

      let pending = refreshInFlight.get(record.id);
      if (!pending) {
        pending = performRefresh(record, credential, refresh).finally(() => {
          if (refreshInFlight.get(record.id) === pending) refreshInFlight.delete(record.id);
        });
        refreshInFlight.set(record.id, pending);
      }
      const result = await pending;
      if (!result.ok) return result;
      return { ...result, credential: structuredClone(result.credential) };
    } catch (error) {
      return outcomeFromError(error);
    }
  }

  // -------------------------------------------------------------------------
  // Disconnect / defaults / queries
  // -------------------------------------------------------------------------

  async function disconnectConnection(args = {}) {
    try {
      const now = clock();
      const record = findScopedConnection(args.connectionId, args.userKey, args.workspaceId);
      if (!record) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.NOT_FOUND, 'No connection was found in this user/workspace scope.', { remedy: 'Refresh the connected accounts list.' });
      }
      const flow = flowMap.get(record.providerId);
      const alreadyDisconnected = record.status === CONNECTION_STATUS.DISCONNECTED;
      try {
        await vault.removeSecret(record.id);
      } catch (error) {
        recordAudit('disconnect_failed', {
          providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId,
          connectionId: record.id, causeCode: safeCauseCode(error),
        });
        throw new ConnectionError(CONNECTION_ERROR_CODES.STORAGE_FAILED, 'The stored credential could not be removed from the secure credential store; the connection was not disconnected.', {
          remedy: 'Unlock the OS keychain / secure store and retry.', retryable: true,
          details: { causeCode: safeCauseCode(error) },
        });
      }
      bumpCredentialEpoch(record.id);
      const isoNow = iso(now);
      record.status = CONNECTION_STATUS.DISCONNECTED;
      record.credentialPresent = false;
      record.credentialExpiresAt = null;
      record.needsReconnect = false;
      record.credentialState = 'removed';
      record.errorCode = null;
      record.disconnectedAt = isoNow;
      record.updatedAt = isoNow;
      for (const [key, connectionId] of defaults) {
        if (connectionId === record.id) defaults.delete(key);
      }
      recordAudit('connection_disconnected', {
        providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId,
        connectionId: record.id, accountSubject: record.account.subject, localCredentialRemoved: true,
      });
      const revocation = {
        providerId: record.providerId,
        providerName: record.providerName,
        url: flow ? flow.revocationUrl : null,
        instructions: flow ? flow.revocationInstructions : `Open the ${record.providerName} account settings and revoke this app's access.`,
        externalRevocationRequired: true,
      };
      return {
        ok: true, connectionId: record.id, providerId: record.providerId, status: CONNECTION_STATUS.DISCONNECTED,
        localCredentialRemoved: true, alreadyDisconnected, revocation, connection: publicRecord(record),
      };
    } catch (error) {
      return outcomeFromError(error);
    }
  }

  async function setDefaultConnection(args = {}) {
    try {
      const record = findScopedConnection(args.connectionId, args.userKey, args.workspaceId);
      if (!record) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.NOT_FOUND, 'No connection was found in this user/workspace scope.', { remedy: 'Refresh the connected accounts list.' });
      }
      if (record.status !== CONNECTION_STATUS.CONNECTED && record.status !== CONNECTION_STATUS.LIMITED) {
        throw new ConnectionError(CONNECTION_ERROR_CODES.NOT_CONNECTED, 'Only a Connected or Connected · Limited account can be the default for its scope.', {
          remedy: 'Reconnect the account before making it the default.',
        });
      }
      const key = defaultKeyOf(record.scope.userKey, record.scope.workspaceId, record.providerId);
      const previous = defaults.get(key) ?? null;
      defaults.set(key, record.id);
      if (previous !== record.id) {
        recordAudit('default_connection_changed', {
          providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId,
          connectionId: record.id, previousConnectionId: previous,
        });
      }
      return {
        ok: true, providerId: record.providerId, connectionId: record.id, previousDefaultId: previous,
        scope: { userKey: record.scope.userKey, workspaceId: record.scope.workspaceId },
      };
    } catch (error) {
      return outcomeFromError(error);
    }
  }

  function getDefaultConnection(args = {}) {
    const scope = requireScope(args.userKey, args.workspaceId);
    if (typeof args.providerId !== 'string' || !args.providerId) invalid('providerId must be a non-empty string.');
    const id = defaults.get(defaultKeyOf(scope.userKey, scope.workspaceId, args.providerId));
    if (!id) return null;
    const record = connections.get(id);
    if (!record || record.status === CONNECTION_STATUS.DISCONNECTED) return null;
    return publicRecord(record);
  }

  function listConnections(args = {}) {
    const scope = requireScope(args.userKey, args.workspaceId);
    if (args.providerId !== undefined && (typeof args.providerId !== 'string' || !args.providerId)) invalid('providerId must be a non-empty string when provided.');
    const includeDisconnected = args.includeDisconnected === true;
    const out = [];
    for (const record of connections.values()) {
      if (record.scope.userKey !== scope.userKey || record.scope.workspaceId !== scope.workspaceId) continue;
      if (args.providerId !== undefined && record.providerId !== args.providerId) continue;
      if (!includeDisconnected && record.status === CONNECTION_STATUS.DISCONNECTED) continue;
      out.push(publicRecord(record));
    }
    // Stable sort: insertion order breaks identical createdAt ties.
    out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return out;
  }

  function getConnection(args = {}) {
    const record = findScopedConnection(args.connectionId, args.userKey, args.workspaceId);
    return record ? publicRecord(record) : null;
  }

  function getAuditLog(args = {}) {
    const limit = args.limit === undefined ? 100 : args.limit;
    if (!Number.isInteger(limit) || limit < 1) invalid('limit must be a positive integer.');
    let items = audit;
    if (args.userKey !== undefined) items = items.filter((entry) => entry.userKey === args.userKey);
    if (args.workspaceId !== undefined) items = items.filter((entry) => entry.workspaceId === args.workspaceId);
    if (args.providerId !== undefined) items = items.filter((entry) => entry.providerId === args.providerId);
    if (args.connectionId !== undefined) items = items.filter((entry) => entry.connectionId === args.connectionId);
    if (Array.isArray(args.types) && args.types.length > 0) {
      const allowed = new Set(args.types);
      items = items.filter((entry) => allowed.has(entry.type));
    }
    return items.slice(-Math.min(limit, auditLimit)).map((entry) => redactSecrets(structuredClone(entry), [...secrets]));
  }

  function getProviderFlow(providerId) {
    const flow = flowMap.get(providerId);
    return flow ? structuredClone(flow) : null;
  }

  function listProviderFlows() {
    return [...flowMap.values()].map((flow) => structuredClone(flow));
  }

  // -------------------------------------------------------------------------
  // Safe metadata export / hydration (V6.5 provider persistence)
  // -------------------------------------------------------------------------

  /**
   * Export the non-secret state of this lifecycle: public connection records,
   * default connection ids, the redacted audit ring and a hash-only attempt
   * index. Never includes credentials, state, nonce, PKCE verifiers, codes or
   * cookies. The result is plain JSON (structuredClone-able).
   */
  function exportState() {
    const now = clock();
    pruneAttempts(now);
    const exportedConnections = [];
    for (const record of connections.values()) exportedConnections.push(structuredClone(record));
    const exportedDefaults = [];
    for (const connectionId of defaults.values()) {
      const record = connections.get(connectionId);
      if (!record) continue;
      exportedDefaults.push({
        userKey: record.scope.userKey,
        workspaceId: record.scope.workspaceId,
        providerId: record.providerId,
        connectionId,
      });
    }
    const exportedAudit = audit.map((entry) => redactSecrets(structuredClone(entry), [...secrets]));
    const exportedAttempts = [];
    for (const attempt of attempts.values()) {
      exportedAttempts.push({
        attemptId: attempt.id,
        providerId: attempt.providerId,
        userKey: attempt.userKey,
        workspaceId: attempt.workspaceId,
        returnTarget: { ...attempt.returnTarget },
        requestedScopes: [...attempt.requestedScopes],
        createdAt: attempt.createdAt,
        expiresAt: attempt.expiresAt,
        status: attempt.status,
        consumedAt: attempt.consumedAt ?? null,
        completion: attempt.completion ?? null,
        stateHash: attempt.stateHash ?? sha256Hex(attempt.state),
      });
    }
    return {
      version: CONNECTION_STATE_VERSION,
      exportedAt: iso(now),
      connections: exportedConnections,
      defaults: exportedDefaults,
      audit: exportedAudit,
      attempts: exportedAttempts,
    };
  }

  function hydrateErrorCode(value) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(value)) return null;
    return value;
  }

  function sanitizeHydratedAudit(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const seq = raw.seq;
    if (!Number.isInteger(seq) || seq <= 0 || seq > Number.MAX_SAFE_INTEGER) return null;
    const at = safeIso(raw.at);
    if (!at) return null;
    if (typeof raw.type !== 'string' || !AUDIT_TYPE_PATTERN.test(raw.type)) return null;
    const entry = { seq, at, type: raw.type };
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'seq' || key === 'at' || key === 'type' || !AUDIT_FIELDS.has(key)) continue;
      // Legacy/foreign persisted state can still carry an unredacted
      // providerError from before SW-399; re-normalise it on hydration so it
      // is never echoed by getAuditLog/exportState or re-saved verbatim.
      if (key === 'providerError') { entry[key] = sanitizeProviderError(value); continue; }
      if (typeof value === 'string') entry[key] = value.slice(0, 300);
      else if (typeof value === 'number' || typeof value === 'boolean' || value === null) entry[key] = value;
      else if (Array.isArray(value)) entry[key] = value.filter((item) => typeof item === 'string').map((item) => item.slice(0, 300)).slice(0, 50);
    }
    return entry;
  }

  /**
   * Build a whitelisted connection record from an untrusted persisted object,
   * re-validating it against the current provider flow (scopes, capabilities,
   * missing scopes, status coherence). Anything unrecognised is dropped, so a
   * persisted `accessToken` field can never enter memory or be echoed back.
   */
  function hydrateConnectionRecord(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'record_not_object' };
    const id = typeof raw.id === 'string' && CONNECTION_ID_PATTERN.test(raw.id) ? raw.id : null;
    if (!id) return { error: 'connection_id_invalid' };
    const providerId = typeof raw.providerId === 'string' ? raw.providerId : '';
    const flow = flowMap.get(providerId);
    if (!flow) return { error: 'provider_not_registered' };
    const userKey = safeText(raw.scope?.userKey, 200);
    const workspaceId = safeText(raw.scope?.workspaceId, 200);
    if (!userKey || !workspaceId) return { error: 'scope_invalid' };
    const account = normalizeVerifiedIdentity(raw.account);
    if (!account) return { error: 'account_invalid' };
    if (raw.identityVerified !== true) return { error: 'identity_not_verified' };
    const requestedRaw = normalizeGrantedScopes(Array.isArray(raw.requestedScopes) ? raw.requestedScopes : null);
    if (!requestedRaw || requestedRaw.length === 0) return { error: 'requested_scopes_invalid' };
    const requestedScopes = requestedRaw.filter((scope) => flow.scopes.requested.includes(scope));
    if (requestedScopes.length === 0) return { error: 'requested_scopes_incompatible' };
    const grantedRaw = normalizeGrantedScopes(Array.isArray(raw.grantedScopes) ? raw.grantedScopes : null);
    if (!grantedRaw) return { error: 'granted_scopes_invalid' };
    const grantedScopes = grantedRaw.filter((scope) => flow.scopes.requested.includes(scope));
    const statusRaw = raw.status;
    if (![CONNECTION_STATUS.CONNECTED, CONNECTION_STATUS.LIMITED, CONNECTION_STATUS.RECONNECT_REQUIRED, CONNECTION_STATUS.DISCONNECTED].includes(statusRaw)) {
      return { error: 'status_invalid' };
    }
    const createdAt = safeIso(raw.createdAt);
    const updatedAt = safeIso(raw.updatedAt);
    if (!createdAt || !updatedAt) return { error: 'timestamp_invalid' };
    const identityVerifiedAt = safeIso(raw.identityVerifiedAt) ?? createdAt;
    const connectedAt = safeIso(raw.connectedAt) ?? createdAt;
    const credentialExpiresAt = safeIso(raw.credentialExpiresAt);
    const lastRefreshedAt = safeIso(raw.lastRefreshedAt);
    const disconnectedAt = safeIso(raw.disconnectedAt);
    let credentialPresent = raw.credentialPresent === true;
    let credentialState = ['valid', 'expired', 'removed'].includes(raw.credentialState) ? raw.credentialState : null;
    let errorCode = hydrateErrorCode(raw.errorCode);
    let status = statusRaw;
    let needsReconnect = raw.needsReconnect === true;
    const grant = evaluateGrant(flow, grantedScopes, requestedScopes);

    if (status === CONNECTION_STATUS.DISCONNECTED) {
      credentialPresent = false;
      credentialState = 'removed';
      needsReconnect = false;
      errorCode = null;
    } else if (status === CONNECTION_STATUS.RECONNECT_REQUIRED) {
      needsReconnect = true;
      if (!credentialState) credentialState = 'expired';
      if (!errorCode) errorCode = CONNECTION_ERROR_CODES.RECONNECT_REQUIRED;
    } else if (!credentialPresent) {
      status = CONNECTION_STATUS.RECONNECT_REQUIRED;
      needsReconnect = true;
      credentialState = 'removed';
      errorCode = 'credential_missing';
    } else if (grant.capabilities.length === 0) {
      status = CONNECTION_STATUS.RECONNECT_REQUIRED;
      needsReconnect = true;
      credentialState = 'expired';
      errorCode = errorCode ?? CONNECTION_ERROR_CODES.RECONNECT_REQUIRED;
    } else {
      status = grant.missingScopes.length === 0 ? CONNECTION_STATUS.CONNECTED : CONNECTION_STATUS.LIMITED;
      needsReconnect = false;
      errorCode = null;
      credentialState = 'valid';
    }

    return {
      record: {
        id,
        providerId: flow.providerId,
        providerName: flow.displayName,
        scope: { userKey, workspaceId },
        account,
        identityVerified: true,
        identityVerifiedAt,
        status,
        requestedScopes,
        grantedScopes,
        missingScopes: [...grant.missingScopes],
        capabilities: grant.capabilities.map((capability) => ({ ...capability, requiresScopes: [...capability.requiresScopes] })),
        usefulCapabilityCount: grant.capabilities.length,
        createdAt,
        updatedAt,
        connectedAt,
        credentialPresent,
        credentialExpiresAt,
        credentialState: credentialState ?? (credentialPresent ? 'valid' : 'removed'),
        lastRefreshedAt,
        needsReconnect,
        errorCode,
        disconnectedAt: status === CONNECTION_STATUS.DISCONNECTED ? (disconnectedAt ?? updatedAt) : null,
      },
    };
  }

  function hydrateAttempt(raw, now) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'attempt_not_object' };
    if (typeof raw.attemptId !== 'string' || !ATTEMPT_ID_PATTERN.test(raw.attemptId)) return { error: 'attempt_id_invalid' };
    if (typeof raw.stateHash !== 'string' || !SHA256_HEX.test(raw.stateHash)) return { error: 'state_hash_invalid' };
    const providerId = typeof raw.providerId === 'string' ? raw.providerId : '';
    const flow = flowMap.get(providerId);
    if (!flow) return { error: 'provider_not_registered' };
    const userKey = safeText(raw.userKey, 200);
    const workspaceId = safeText(raw.workspaceId, 200);
    if (!userKey || !workspaceId) return { error: 'scope_invalid' };
    let returnTarget;
    try { returnTarget = normalizeReturnTarget(raw.returnTarget); }
    catch { return { error: 'return_target_invalid' }; }
    const requestedScopes = normalizeGrantedScopes(Array.isArray(raw.requestedScopes) ? raw.requestedScopes : null);
    if (!requestedScopes || requestedScopes.length === 0) return { error: 'requested_scopes_invalid' };
    if (requestedScopes.some((scope) => !flow.scopes.requested.includes(scope))) return { error: 'requested_scopes_incompatible' };
    const createdAt = safeIsoMs(raw.createdAt);
    const expiresAt = safeIsoMs(raw.expiresAt);
    if (createdAt === null || expiresAt === null || expiresAt <= createdAt) return { error: 'attempt_timestamp_invalid' };
    if (expiresAt + ATTEMPT_RETENTION_MS < now) return { error: 'attempt_expired' };
    const allowedStatuses = new Set(['pending', 'verifying', 'interrupted', 'expired', 'stale', 'completed', 'failed', 'denied']);
    if (typeof raw.status !== 'string' || !allowedStatuses.has(raw.status)) return { error: 'attempt_status_invalid' };
    let consumedAt = raw.consumedAt === null || raw.consumedAt === undefined ? null : safeIsoMs(raw.consumedAt);
    let completion = typeof raw.completion === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(raw.completion) ? raw.completion : null;
    let status = raw.status;
    if (status === 'pending' || status === 'verifying') {
      // The live state / nonce / PKCE verifier are never persisted, so a
      // pending attempt cannot complete after a restart. Keep a tombstone so a
      // late callback gets a clean `attempt_expired` and the entry is pruned.
      status = 'interrupted';
      consumedAt = null;
      completion = 'interrupted';
    }
    return {
      attempt: {
        id: raw.attemptId,
        providerId,
        userKey,
        workspaceId,
        returnTarget,
        requestedScopes,
        stateHash: raw.stateHash,
        createdAt,
        expiresAt,
        status,
        consumedAt,
        completion,
      },
    };
  }

  /**
   * Restore a snapshot produced by exportState (or a persisted document) into
   * this lifecycle. Never throws on malformed input. Every record is validated
   * against the current flows and rebuilt from a field allow-list; invalid
   * entries are skipped and reported as safe issue codes. Existing in-memory
   * records/defaults/attempts are never overwritten.
   */
  function hydrateState(snapshot) {
    const failed = (code) => ({
      ok: false,
      error: { code, message: 'The persisted connection metadata was not accepted; nothing was restored.' },
      restored: { connections: 0, defaults: 0, audit: 0, attempts: 0 },
      skipped: { connections: 0, defaults: 0, audit: 0, attempts: 0 },
      attemptStateHashes: [],
      issues: [],
    });
    try {
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return failed('invalid_state');
      if (snapshot.version !== undefined && snapshot.version !== CONNECTION_STATE_VERSION) return failed('unsupported_state_version');
      const now = clock();
      const issues = [];
      const restored = { connections: 0, defaults: 0, audit: 0, attempts: 0 };
      const skipped = { connections: 0, defaults: 0, audit: 0, attempts: 0 };
      const note = (issue) => { if (issues.length < 100) issues.push(issue); };

      // Stage everything first; commit only after every validator ran.
      const stagingConnections = new Map();
      const connectionCandidates = Array.isArray(snapshot.connections) ? snapshot.connections.slice(0, 5000) : [];
      for (const raw of connectionCandidates) {
        const result = hydrateConnectionRecord(raw);
        if (result.error) { skipped.connections += 1; note(`connection:${result.error}`); continue; }
        if (connections.has(result.record.id) || stagingConnections.has(result.record.id)) { skipped.connections += 1; continue; }
        stagingConnections.set(result.record.id, result.record);
      }
      const stagedView = (id) => stagingConnections.get(id) ?? connections.get(id);

      const stagingDefaults = [];
      const defaultCandidates = Array.isArray(snapshot.defaults) ? snapshot.defaults.slice(0, 5000) : [];
      for (const raw of defaultCandidates) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { skipped.defaults += 1; continue; }
        const userKey = safeText(raw.userKey, 200);
        const workspaceId = safeText(raw.workspaceId, 200);
        const providerId = typeof raw.providerId === 'string' ? raw.providerId : '';
        const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId : '';
        const record = stagedView(connectionId);
        if (!userKey || !workspaceId || !providerId || !record
          || record.providerId !== providerId
          || record.scope.userKey !== userKey || record.scope.workspaceId !== workspaceId
          || record.status === CONNECTION_STATUS.DISCONNECTED) { skipped.defaults += 1; continue; }
        const key = defaultKeyOf(userKey, workspaceId, providerId);
        if (defaults.has(key) || stagingDefaults.some((entry) => entry.key === key)) { skipped.defaults += 1; continue; }
        stagingDefaults.push({ key, connectionId });
      }

      const stagingAudit = [];
      let nextAuditSeq = auditSeq;
      const seenSeq = new Set();
      const auditCandidates = Array.isArray(snapshot.audit) ? snapshot.audit.slice(0, 5000) : [];
      for (const raw of auditCandidates) {
        const entry = sanitizeHydratedAudit(raw);
        if (!entry) { skipped.audit += 1; continue; }
        if (seenSeq.has(entry.seq) || entry.seq <= auditSeq) { skipped.audit += 1; continue; }
        seenSeq.add(entry.seq);
        stagingAudit.push(entry);
        if (entry.seq > nextAuditSeq) nextAuditSeq = entry.seq;
      }
      stagingAudit.sort((a, b) => a.seq - b.seq);

      const stagingAttempts = [];
      const attemptHashes = [];
      const attemptCandidates = Array.isArray(snapshot.attempts) ? snapshot.attempts.slice(0, 5000) : [];
      for (const raw of attemptCandidates) {
        const result = hydrateAttempt(raw, now);
        if (result.error) {
          skipped.attempts += 1;
          if (result.error !== 'attempt_expired') note(`attempt:${result.error}`);
          continue;
        }
        const attempt = result.attempt;
        if (attempts.has(attempt.id) || stateIndex.has(attempt.stateHash)
          || stagingAttempts.some((entry) => entry.id === attempt.id || entry.stateHash === attempt.stateHash)) {
          skipped.attempts += 1;
          continue;
        }
        stagingAttempts.push(attempt);
        attemptHashes.push(attempt.stateHash);
      }

      // Commit.
      for (const [id, record] of stagingConnections) { connections.set(id, record); restored.connections += 1; }
      for (const entry of stagingDefaults) { defaults.set(entry.key, entry.connectionId); restored.defaults += 1; }
      for (const entry of stagingAudit) { audit.push(entry); restored.audit += 1; }
      if (nextAuditSeq > auditSeq) auditSeq = nextAuditSeq;
      while (audit.length > auditLimit) audit.shift();
      for (const attempt of stagingAttempts) {
        attempts.set(attempt.id, attempt);
        stateIndex.set(attempt.stateHash, attempt.id);
        restored.attempts += 1;
      }
      return { ok: true, restored, skipped, attemptStateHashes: attemptHashes, issues: issues.slice(0, 100) };
    } catch {
      return failed('invalid_state');
    }
  }

  /**
   * Verify that each active connection still has a credential bundle in the
   * vault, addressed by its stable connection id. A missing bundle marks the
   * record `Reconnect required` (never silently reports Connected) and records
   * a redacted `credential_missing` audit event. Returns counts only.
   */
  async function reconcileWithVault() {
    const summary = { checked: 0, present: 0, missing: 0, errors: 0 };
    for (const record of connections.values()) {
      if (record.status !== CONNECTION_STATUS.CONNECTED && record.status !== CONNECTION_STATUS.LIMITED) continue;
      if (record.credentialPresent !== true) continue;
      summary.checked += 1;
      let present;
      try { present = await vault.hasSecret(record.id); }
      catch { summary.errors += 1; continue; }
      if (present === true) { summary.present += 1; continue; }
      summary.missing += 1;
      markReconnect(record, 'credential_missing');
      record.credentialPresent = false;
      recordAudit('credential_missing', {
        providerId: record.providerId, userKey: record.scope.userKey, workspaceId: record.scope.workspaceId, connectionId: record.id,
      });
    }
    return summary;
  }

  // V6.5 provider persistence: safe metadata snapshot / restore.
  return Object.freeze({
    contractVersion: CONNECTION_CONTRACT_VERSION,
    apiVersion: CONNECTION_API_VERSION,
    beginAuthorization,
    completeAuthorization,
    getAccessCredential,
    disconnectConnection,
    setDefaultConnection,
    getDefaultConnection,
    listConnections,
    getConnection,
    getAuditLog,
    getProviderFlow,
    listProviderFlows,
    exportState,
    hydrateState,
    reconcileWithVault,
  });
}

export const CONNECTION_FLOW_CONFIGS = PROVIDER_FLOW_CONFIGS;

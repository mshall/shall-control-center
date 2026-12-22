// V7 D3 — Free mobile remote control: pure deterministic core.
//
// Scope of this module: pairing challenge lifecycle, scoped device credentials,
// live connection / revocation, sequenced event replay with gap detection,
// client-command-id deduplication, offline queue reconciliation, approval
// confirmation strength, emergency-stop scope + honesty, secret redaction for
// logs/push and a D3 Travel Mode readiness evaluation.
//
// This module is deliberately pure and in-memory:
//   - no I/O, no network, no timers, no database, no app.js / relay wiring;
//   - injectable clock (`now`), id factory (`idFactory`) and byte source
//     (`randomBytes`) make every state transition deterministic in tests;
//   - identity verification and strong-confirmation verification are injected
//     ports: when a port is missing the relevant flow fails closed;
//   - the desktop host remains the single execution authority. A mobile
//     command is `pending` until the host calls `acknowledgeCommand` with a
//     receipt. Merely submitting (or reconnecting) never marks it executed.
//
// Security invariants enforced here:
//   - the QR payload contains only a short-lived, single-use challenge token
//     and non-secret host/pairing identifiers — never a device credential;
//   - only SHA-256 hashes of QR tokens, manual codes and credentials are kept
//     in service state; raw secrets are returned once and never logged;
//   - permissions are the four independent scopes in REMOTE_SCOPES; `full_admin`
//     is explicitly not grantable and is never inherited by a paired device;
//   - a paired device is bound to an authenticated identity and matching
//     device fingerprint confirmed by the desktop actor who created the pairing;
//   - revocation is immediate for already-open connections;
//   - events replay strictly in sequence order; a retention gap forces a
//     snapshot resync instead of silently skipping events;
//   - commands from the same device dedupe on the client-generated command id.

import { createHash, randomBytes as nodeRandomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const REMOTE_CONTROL_FORMAT = 'shall-remote-control';
export const REMOTE_CONTROL_VERSION = 1;

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

export const REMOTE_SCOPES = Object.freeze({
  VIEW: 'view',
  SUBMIT_PROMPTS: 'submit_prompts',
  APPROVE_SCOPED: 'approve_scoped',
  EMERGENCY_STOP: 'emergency_stop',
});

export const REMOTE_SCOPE_LIST = Object.freeze(Object.values(REMOTE_SCOPES));

/**
 * Full Admin Access is a desktop/owner capability. It is intentionally NOT in
 * REMOTE_SCOPE_LIST and can never be requested, confirmed or granted to a
 * mobile device through this module.
 */
export const FULL_ADMIN_SCOPE = 'full_admin';

export const REMOTE_SCOPE_DESCRIPTIONS = Object.freeze({
  view: 'View progress, Goals, results and redacted live logs. No mutation.',
  submit_prompts: 'Submit prompts (typed or voice transcript) to the desktop queue. No approval or stop power.',
  approve_scoped: 'Approve only the approval scopes explicitly granted with this credential. High-impact approvals need a fresh stronger confirmation.',
  emergency_stop: 'Request a stop for a task, project, workspace or the whole account. The request is pending until the host confirms receipt; never shown as executed without a host receipt.',
});

export const COMMAND_KINDS = Object.freeze({
  SUBMIT_PROMPT: 'submit_prompt',
  APPROVE_SCOPED: 'approve_scoped',
  EMERGENCY_STOP: 'emergency_stop',
});

export const COMMAND_KIND_LIST = Object.freeze(Object.values(COMMAND_KINDS));

export const COMMAND_SCOPE = Object.freeze({
  submit_prompt: REMOTE_SCOPES.SUBMIT_PROMPTS,
  approve_scoped: REMOTE_SCOPES.APPROVE_SCOPED,
  emergency_stop: REMOTE_SCOPES.EMERGENCY_STOP,
});

export const PAIRING_STATUS = Object.freeze({
  PENDING: 'pending',
  CLAIMED: 'claimed',
  CONFIRMED: 'confirmed',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
  LOCKED: 'locked',
});

export const COMMAND_STATUS = Object.freeze({
  PENDING: 'pending',
  EXECUTED: 'executed',
  FAILED: 'failed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
});

export const COMMAND_DISPLAY_STATUS = Object.freeze({
  WAITING_FOR_CONNECTION: 'waiting_for_connection',
  PENDING_HOST_RECEIPT: 'pending_host_receipt',
  NOT_CONFIRMED: 'not_confirmed',
  NOT_SENT: 'not_sent',
  EXECUTED: 'executed',
  FAILED: 'failed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
});

export const EMERGENCY_STOP_SCOPE_TYPES = Object.freeze(['task', 'project', 'workspace', 'account']);

export const STRONG_CONFIRMATION_METHODS = Object.freeze(['passkey', 'reauthentication', 'typed_phrase', 'biometric']);

export const HIGH_IMPACT_ACTION_KINDS = Object.freeze([
  'deploy_production',
  'publish',
  'send_external',
  'delete_project',
  'spend_money',
  'change_permissions',
  'rotate_credentials',
]);

/** Honesty copy attached to every emergency-stop request and to Travel Mode. */
export const EMERGENCY_STOP_HONESTY = Object.freeze({
  remoteWakeSupported: false,
  offlineEmergencyStopGuaranteed: false,
  statement:
    'Emergency Stop requires a reachable, awake desktop host. A sleeping, powered-off, fully quit or offline host cannot receive this request; remote wake is not supported and delivery of an offline stop is not guaranteed. Treat a request as not delivered until the host confirms execution.',
});

// ---------------------------------------------------------------------------
// Config / errors
// ---------------------------------------------------------------------------

export const REMOTE_CONTROL_DEFAULTS = Object.freeze({
  pairingTtlMs: 5 * 60 * 1000,
  manualCodeLength: 8,
  manualMaxAttempts: 5,
  pairingClaimsPerWindow: 20,
  pairingClaimWindowMs: 10 * 60 * 1000,
  commandsPerWindow: 60,
  commandWindowMs: 60 * 1000,
  approvalsPerWindow: 10,
  approvalWindowMs: 60 * 1000,
  credentialTtlMs: 30 * 24 * 60 * 60 * 1000,
  strongConfirmationMaxAgeMs: 2 * 60 * 1000,
  futureSkewMs: 60 * 1000,
  maxClientCommandIdLength: 160,
  maxPromptChars: 20_000,
  eventBufferSize: 500,
  auditBufferSize: 1000,
  maxApprovalScopes: 200,
  maxRateBuckets: 5000,
});

export const REMOTE_CONTROL_LIMITS = Object.freeze({
  minPairingTtlMs: 30 * 1000,
  maxPairingTtlMs: 15 * 60 * 1000,
  minCredentialTtlMs: 60 * 1000,
  maxCredentialTtlMs: 90 * 24 * 60 * 60 * 1000,
  minManualCodeLength: 6,
  maxManualCodeLength: 16,
  maxManualAttempts: 20,
  maxApprovalScopes: 200,
  maxRateWindowMs: 24 * 60 * 60 * 1000,
});

const CONFIG_ZERO_ALLOWED = new Set(['futureSkewMs']);

/**
 * Error type for every fail-closed rejection from this module. `code` is a
 * stable machine-readable reason; `details` carries non-secret context.
 */
export class RemoteControlError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'RemoteControlError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details) => { throw new RemoteControlError(code, message, details); };

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : structuredClone(value));
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    return Date.parse(trimmed);
  }
  return NaN;
}

const iso = (ms) => new Date(ms).toISOString();

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function requirePlainObject(value, code, label) {
  if (!isRecord(value)) fail(code, `${label} must be a plain object.`);
  return value;
}

function requireText(value, code, label, { maxLength = 500 } = {}) {
  if (typeof value !== 'string' || value.trim() === '') fail(code, `${label} must be a non-empty string.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) fail(code, `${label} must be at most ${maxLength} characters.`);
  return trimmed;
}

const SCOPE_ORDER = new Map(REMOTE_SCOPE_LIST.map((scope, index) => [scope, index]));
const sortScopes = (scopes) => [...new Set(scopes)].sort((a, b) => SCOPE_ORDER.get(a) - SCOPE_ORDER.get(b));

// ---------------------------------------------------------------------------
// Redaction (logs, events, push, audit)
// ---------------------------------------------------------------------------

const SECRET_KEY_RE = /^(?:authorization|proxy[_-]?authorization|cookie|set[_-]?cookie|.*[_-]?token|token|.*[_-]?secret|secret|password|passwd|passphrase|.*[_-]?password|.*[_-]?credential|credential|credential[_-]?hash|private[_-]?key|public[_-]?key|api[_-]?key|.*[_-]?signature|signature|pairing[_-]?code|manual[_-]?code|qr[_-]?token|qr[_-]?payload|qr[_-]?token[_-]?hash|manual[_-]?code[_-]?hash|session[_-]?id|session[_-]?token|otp|totp)$/i;

export function isSecretKey(key) {
  return typeof key === 'string' && SECRET_KEY_RE.test(key);
}

const SECRET_PATTERNS = Object.freeze([
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED:private_key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED:token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED:jwt]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED:github_token]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED:github_token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED:aws_key]'],
  [/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED:api_key]'],
  [/\bya29\.[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:oauth_token]'],
  [
    /(\b(?:password|passwd|passphrase|secret|api[_-]?key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|authorization|credential|pairing[_-]?code|manual[_-]?code|qr[_-]?token|session[_-]?token)\b\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
    '$1[REDACTED:secret]',
  ],
]);

/**
 * Redact common secret shapes from a single string. Deterministic and total:
 * always returns a string.
 */
export function redactSecrets(value) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

/** Deep-redact secrets (by shape and by key name) without truncating. */
export function redactSecretsDeep(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value);
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactSecretsDeep(item, seen));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = isSecretKey(key) ? '[REDACTED:secret]' : redactSecretsDeep(item, seen);
  }
  return out;
}

/**
 * Build a log-safe representation: secret redaction plus bounded string,
 * array and depth limits. Never throws on cycles.
 */
export function redactForLog(value, options = {}) {
  const maxStringLength = Number.isInteger(options.maxStringLength) && options.maxStringLength > 0 ? options.maxStringLength : 500;
  const maxArrayLength = Number.isInteger(options.maxArrayLength) && options.maxArrayLength > 0 ? options.maxArrayLength : 50;
  const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : 6;
  const seen = new WeakSet();

  const clip = (text) => (text.length > maxStringLength ? `${text.slice(0, maxStringLength)}…[truncated]` : text);

  const walk = (input, depth) => {
    if (input === null || input === undefined) return input;
    if (typeof input === 'string') return clip(redactSecrets(input));
    if (typeof input !== 'object') return input;
    if (seen.has(input)) return '[Circular]';
    if (depth >= maxDepth) return '[Truncated]';
    seen.add(input);
    if (Array.isArray(input)) {
      const items = input.slice(0, maxArrayLength).map((item) => walk(item, depth + 1));
      if (input.length > maxArrayLength) items.push(`…[${input.length - maxArrayLength} more]`);
      return items;
    }
    const out = {};
    for (const [key, item] of Object.entries(input)) {
      if (isSecretKey(key)) out[key] = '[REDACTED:secret]';
      else out[key] = walk(item, depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

/**
 * Redact a push notification before it leaves the host. Secrets in title, body
 * and data are always removed; `lockScreen` also suppresses the preview body.
 */
export function redactPushNotification(notification = {}, options = {}) {
  requirePlainObject(notification, 'invalid_input', 'notification');
  const lockScreen = options.lockScreen === true || notification.lockScreen === true;
  const title = redactSecrets(String(notification.title ?? '')).slice(0, 120);
  const rawBody = redactSecrets(String(notification.body ?? ''));
  const body = lockScreen ? 'Open Shall Control Center to view this update.' : rawBody.slice(0, 240);
  const data = notification.data === undefined ? {} : redactForLog(notification.data, { maxStringLength: 240, maxArrayLength: 20, maxDepth: 4 });
  return {
    title,
    body,
    data,
    lockScreen: Boolean(lockScreen),
    redacted: true,
    contentHidden: lockScreen,
    ...(notification.tag ? { tag: redactSecrets(String(notification.tag)).slice(0, 80) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Pairing QR helpers
// ---------------------------------------------------------------------------

/**
 * Parse the ephemeral QR payload displayed at Desktop → Settings → Remote
 * Control → Pair device. Returns only the non-secret identifiers and the
 * short-lived challenge token.
 */
export function parsePairingQr(payload) {
  if (typeof payload !== 'string' || payload.length === 0) fail('qr_invalid', 'QR payload must be a non-empty string.');
  let url;
  try {
    url = new URL(payload);
  } catch {
    fail('qr_invalid', 'QR payload is not a valid pairing link.');
  }
  if (url.protocol !== 'shall-remote:') fail('qr_invalid', 'QR payload has an unexpected protocol.');
  const hostId = url.searchParams.get('host');
  const pairingId = url.searchParams.get('pairing');
  const token = url.searchParams.get('token');
  if (!hostId || !pairingId || !token) fail('qr_invalid', 'QR payload is missing pairing fields.');
  return { hostId, pairingId, token };
}

const MANUAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizeManualCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatManualCode(code) {
  return code.length % 4 === 0 ? code.match(/.{1,4}/g).join('-') : code;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class RemoteControlService {
  #now;
  #idFactory;
  #randomBytes;
  #verifyIdentity;
  #verifyStrongConfirmation;
  #config;
  #hostId;

  #challenges = new Map();
  #manualIndex = new Map();
  #credentials = new Map();
  #credentialByHash = new Map();
  #connections = new Map();
  #events = [];
  #latestSeq = 0;
  #snapshot = { data: {}, revision: 0, setAt: null };
  #commands = new Map();
  #commandOrder = [];
  #rate = new Map();
  #audit = [];
  #auditSeq = 0;

  constructor(options = {}) {
    requirePlainObject(options, 'invalid_config', 'RemoteControlService options');
    const allowed = new Set(['now', 'idFactory', 'randomBytes', 'hostId', 'verifyIdentity', 'verifyStrongConfirmation', 'config']);
    for (const key of Object.keys(options)) {
      if (!allowed.has(key)) fail('invalid_config', `unknown RemoteControlService option: ${key}`);
    }
    this.#now = options.now === undefined ? () => Date.now() : options.now;
    if (typeof this.#now !== 'function') fail('invalid_config', 'now must be a function returning epoch ms, Date or ISO timestamp.');
    this.#randomBytes = options.randomBytes === undefined ? nodeRandomBytes : options.randomBytes;
    if (typeof this.#randomBytes !== 'function') fail('invalid_config', 'randomBytes must be a function.');
    this.#idFactory = options.idFactory === undefined
      ? (prefix) => `${prefix}_${nodeRandomBytes(6).toString('hex')}`
      : options.idFactory;
    if (typeof this.#idFactory !== 'function') fail('invalid_config', 'idFactory must be a function(prefix) => string.');
    this.#hostId = options.hostId === undefined ? 'host-local' : requireText(options.hostId, 'invalid_config', 'hostId', { maxLength: 200 });
    if (options.verifyIdentity !== undefined && typeof options.verifyIdentity !== 'function') fail('invalid_config', 'verifyIdentity must be a function.');
    if (options.verifyStrongConfirmation !== undefined && typeof options.verifyStrongConfirmation !== 'function') fail('invalid_config', 'verifyStrongConfirmation must be a function.');
    this.#verifyIdentity = options.verifyIdentity ?? null;
    this.#verifyStrongConfirmation = options.verifyStrongConfirmation ?? null;
    this.#config = this.#resolveConfig(options.config);
  }

  // --- internals -----------------------------------------------------------

  #resolveConfig(input) {
    if (input !== undefined && !isRecord(input)) fail('invalid_config', 'config must be a plain object.');
    const config = { ...REMOTE_CONTROL_DEFAULTS, ...(input ?? {}) };
    for (const key of Object.keys(config)) {
      if (!(key in REMOTE_CONTROL_DEFAULTS)) fail('invalid_config', `unknown config key: ${key}`);
    }
    for (const [key, value] of Object.entries(config)) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        fail('invalid_config', `config.${key} must be a non-negative integer.`);
      }
      if (value === 0 && !CONFIG_ZERO_ALLOWED.has(key)) fail('invalid_config', `config.${key} must be positive.`);
    }
    const L = REMOTE_CONTROL_LIMITS;
    if (config.pairingTtlMs < L.minPairingTtlMs || config.pairingTtlMs > L.maxPairingTtlMs) {
      fail('invalid_config', `pairingTtlMs must be between ${L.minPairingTtlMs} and ${L.maxPairingTtlMs}.`);
    }
    if (config.credentialTtlMs < L.minCredentialTtlMs || config.credentialTtlMs > L.maxCredentialTtlMs) {
      fail('invalid_config', `credentialTtlMs must be between ${L.minCredentialTtlMs} and ${L.maxCredentialTtlMs}.`);
    }
    if (config.manualCodeLength < L.minManualCodeLength || config.manualCodeLength > L.maxManualCodeLength) {
      fail('invalid_config', `manualCodeLength must be between ${L.minManualCodeLength} and ${L.maxManualCodeLength}.`);
    }
    if (config.manualMaxAttempts > L.maxManualAttempts) {
      fail('invalid_config', `manualMaxAttempts must be at most ${L.maxManualAttempts}.`);
    }
    if (config.maxApprovalScopes > L.maxApprovalScopes || config.maxApprovalScopes < 1) {
      fail('invalid_config', `maxApprovalScopes must be between 1 and ${L.maxApprovalScopes}.`);
    }
    if (config.commandWindowMs > L.maxRateWindowMs || config.pairingClaimWindowMs > L.maxRateWindowMs || config.approvalWindowMs > L.maxRateWindowMs) {
      fail('invalid_config', `rate-limit windows must be at most ${L.maxRateWindowMs}.`);
    }
    return Object.freeze(config);
  }

  #nowMs() {
    let value;
    try { value = this.#now(); } catch { fail('invalid_clock', 'The injected clock threw.'); }
    const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) fail('invalid_clock', 'The injected clock returned an invalid time.');
    return ms;
  }

  #nowIso() { return iso(this.#nowMs()); }

  #random(length) {
    let out;
    try { out = this.#randomBytes(length); } catch { fail('random_source_failed', 'The byte source threw.'); }
    const buf = Buffer.isBuffer(out) ? out : Buffer.from(out ?? []);
    if (buf.length < length) fail('random_source_failed', `The byte source returned fewer than ${length} bytes.`);
    return buf.subarray(0, length);
  }

  #nextId(prefix) {
    let id;
    try { id = this.#idFactory(prefix); } catch { fail('id_generation_failed', 'The id factory threw.'); }
    if (typeof id !== 'string' || id.trim() === '') fail('id_generation_failed', 'The id factory returned an empty id.');
    return id;
  }

  #auditEvent(action, detail = {}) {
    this.#auditSeq += 1;
    this.#audit.push({
      seq: this.#auditSeq,
      at: this.#nowIso(),
      action,
      detail: redactForLog(detail, { maxStringLength: 200, maxArrayLength: 20, maxDepth: 4 }),
    });
    while (this.#audit.length > this.#config.auditBufferSize) this.#audit.shift();
  }

  #sweep() {
    const now = this.#nowMs();
    for (const record of this.#challenges.values()) {
      if ((record.status === PAIRING_STATUS.PENDING || record.status === PAIRING_STATUS.CLAIMED)
        && now >= Date.parse(record.expiresAt)) {
        record.status = PAIRING_STATUS.EXPIRED;
        record.expiredAt = iso(now);
        this.#auditEvent('pairing_expired', { pairingId: record.pairingId });
      }
    }
  }

  #credentialState(credential, now = this.#nowMs()) {
    if (!credential) return 'invalid';
    if (credential.revokedAt) return 'revoked';
    if (now >= Date.parse(credential.expiresAt)) return 'expired';
    return 'active';
  }

  #consumeRate(bucket, key, max, windowMs) {
    const now = this.#nowMs();
    if (this.#rate.size >= this.#config.maxRateBuckets && !this.#rate.has(`${bucket}:${key}`)) this.#rate.clear();
    const storeKey = `${bucket}:${key}`;
    const previous = this.#rate.get(storeKey) ?? [];
    const kept = previous.filter((stamp) => stamp > now - windowMs);
    if (kept.length >= max) {
      const retryAfterMs = Math.max(1, kept[0] + windowMs - now);
      fail('rate_limited', `Too many ${bucket} requests; retry in ${Math.ceil(retryAfterMs / 1000)}s.`, {
        bucket, limit: max, windowMs, retryAfterMs,
      });
    }
    kept.push(now);
    this.#rate.set(storeKey, kept);
  }

  #normalizeRequestedScopes(scopes) {
    const input = scopes === undefined ? [REMOTE_SCOPES.VIEW] : scopes;
    if (!Array.isArray(input) || input.length === 0) fail('invalid_scope', 'scopes must be a non-empty array.');
    for (const scope of input) {
      if (typeof scope !== 'string' || !REMOTE_SCOPE_LIST.includes(scope)) {
        if (scope === FULL_ADMIN_SCOPE) {
          fail('scope_not_grantable', 'Full Admin Access can never be granted to a mobile device.', { scope });
        }
        fail('scope_not_grantable', `Unknown or non-grantable mobile scope: ${String(scope)}`, { scope });
      }
    }
    const normalized = sortScopes(input);
    if (normalized.length === 0) fail('invalid_scope', 'scopes must contain at least one grantable scope.');
    return normalized;
  }

  #normalizeGrantScopes(scopes, requestedScopes) {
    const normalized = this.#normalizeRequestedScopes(scopes);
    for (const scope of normalized) {
      if (!requestedScopes.includes(scope)) {
        fail('scope_not_requested', `Scope '${scope}' was not part of the pairing request and cannot be added at confirmation.`, { scope });
      }
    }
    return normalized;
  }

  #verifyMobileIdentity(identity, context) {
    if (!isRecord(identity)) fail('identity_unverified', 'Authenticated identity is required to claim a pairing.');
    if (typeof this.#verifyIdentity !== 'function') {
      fail('identity_verifier_missing', 'No identity verifier is configured; pairing fails closed.');
    }
    let out;
    try { out = this.#verifyIdentity({ identity, ...context }); } catch { fail('identity_unverified', 'Identity verification failed.'); }
    if (!out || out.verified !== true || typeof out.subject !== 'string' || out.subject.trim() === '') {
      fail('identity_unverified', 'The mobile identity could not be verified.');
    }
    return {
      subject: out.subject.trim().slice(0, 320),
      provider: typeof out.provider === 'string' && out.provider.trim() !== '' ? out.provider.trim().slice(0, 80) : null,
    };
  }

  #normalizeDevice(device) {
    if (!isRecord(device)) fail('invalid_device', 'Matching device details are required.');
    const name = requireText(device.name, 'invalid_device', 'device.name', { maxLength: 120 });
    const platform = requireText(device.platform, 'invalid_device', 'device.platform', { maxLength: 60 });
    const normalized = { name: redactSecrets(name), platform };
    if (device.appVersion !== undefined) normalized.appVersion = String(device.appVersion).slice(0, 40);
    if (device.model !== undefined) normalized.model = redactSecrets(String(device.model)).slice(0, 80);
    if (device.publicKey !== undefined) {
      if (typeof device.publicKey !== 'string' || device.publicKey.length > 4096) {
        fail('invalid_device', 'device.publicKey must be a string of at most 4096 characters.');
      }
      normalized.publicKey = device.publicKey;
    }
    return { device: normalized, deviceFingerprint: sha256Hex(canonicalJson(normalized)) };
  }

  #assertChallengeClaimable(record, { allowClaimed = false } = {}) {
    const status = record.status;
    if (status === PAIRING_STATUS.PENDING) {
      if (this.#nowMs() >= Date.parse(record.expiresAt)) {
        record.status = PAIRING_STATUS.EXPIRED;
        record.expiredAt = this.#nowIso();
        fail('pairing_expired', 'This pairing challenge has expired. Create a new one on the desktop.');
      }
      return;
    }
    if (status === PAIRING_STATUS.CLAIMED) {
      if (allowClaimed) {
        if (this.#nowMs() >= Date.parse(record.expiresAt)) {
          record.status = PAIRING_STATUS.EXPIRED;
          record.expiredAt = this.#nowIso();
          fail('pairing_expired', 'This pairing challenge has expired. Create a new one on the desktop.');
        }
        return;
      }
      fail('pairing_already_claimed', 'This pairing challenge has already been claimed.');
    }
    if (status === PAIRING_STATUS.CONFIRMED) fail('pairing_already_confirmed', 'This pairing challenge has already been confirmed and used.');
    if (status === PAIRING_STATUS.EXPIRED) fail('pairing_expired', 'This pairing challenge has expired. Create a new one on the desktop.');
    if (status === PAIRING_STATUS.CANCELLED) fail('pairing_cancelled', 'This pairing challenge was cancelled on the desktop.');
    if (status === PAIRING_STATUS.LOCKED) fail('pairing_locked', 'This pairing challenge is locked after too many failed manual-code attempts.');
    fail('pairing_invalid_state', `Pairing challenge is not claimable (state: ${String(status)}).`);
  }

  #pairingView(record) {
    const claim = record.claim;
    return {
      pairingId: record.pairingId,
      hostId: record.hostId,
      status: record.status,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      desktopUserId: record.desktopUserId,
      desktopActorId: record.desktopActorId,
      requestedScopes: [...record.requestedScopes],
      device: claim ? clone(claim.device) : null,
      identity: claim ? clone(claim.identity) : null,
      deviceFingerprint: claim ? claim.deviceFingerprint : null,
      claimedAt: record.claimedAt ?? null,
      confirmedAt: record.confirmedAt ?? null,
      expiredAt: record.expiredAt ?? null,
      cancelledAt: record.cancelledAt ?? null,
      credentialId: record.credentialId ?? null,
      deviceId: record.deviceId ?? null,
      manualAttemptsRemaining: Math.max(0, this.#config.manualMaxAttempts - record.manualAttempts),
    };
  }

  #credentialView(credential) {
    return {
      credentialId: credential.credentialId,
      deviceId: credential.deviceId,
      label: credential.label,
      device: clone(credential.device),
      identity: clone(credential.identity),
      deviceFingerprint: credential.deviceFingerprint,
      scopes: [...credential.scopes],
      approvalScopeIds: [...credential.approvalScopeIds],
      pairedAt: credential.issuedAt,
      issuedAt: credential.issuedAt,
      expiresAt: credential.expiresAt,
      lastSeenAt: credential.lastSeenAt,
      state: this.#credentialState(credential),
      revokedAt: credential.revokedAt,
      revokedBy: credential.revokedBy,
      revokeReason: credential.revokeReason,
      fullAdminGranted: false,
    };
  }

  #connectionView(connection) {
    const credential = this.#credentials.get(connection.credentialId);
    const credentialState = this.#credentialState(credential);
    return {
      connectionId: connection.connectionId,
      deviceId: connection.deviceId,
      state: connection.state,
      connected: connection.state === 'connected' && credentialState === 'active',
      connectedAt: connection.connectedAt,
      reconnectedAt: connection.reconnectedAt ?? null,
      disconnectedAt: connection.disconnectedAt ?? null,
      reason: connection.reason ?? null,
      credentialState,
      lastAckSeq: connection.lastAckSeq,
      lastSeenAt: connection.lastSeenAt,
    };
  }

  #closeConnection(connection, reason) {
    if (connection.state === 'connected') {
      connection.state = 'disconnected';
      connection.disconnectedAt = this.#nowIso();
      connection.reason = reason;
    }
  }

  /** Validate a connection's credential; throws credential_revoked/expired. */
  #activateConnection(connectionId) {
    if (typeof connectionId !== 'string' || connectionId.trim() === '') fail('connection_not_found', 'connectionId is required.');
    const connection = this.#connections.get(connectionId);
    if (!connection) fail('connection_not_found', 'Unknown mobile connection.');
    const credential = this.#credentials.get(connection.credentialId);
    if (!credential) fail('credential_invalid', 'The mobile credential no longer exists.');
    const state = this.#credentialState(credential);
    if (state === 'revoked') {
      this.#closeConnection(connection, 'credential_revoked');
      fail('credential_revoked', 'This device credential was revoked. Revocation applies immediately to open connections.');
    }
    if (state === 'expired') {
      this.#closeConnection(connection, 'credential_expired');
      fail('credential_expired', 'This device credential has expired. Pair the device again.');
    }
    return { connection, credential };
  }

  #requireActiveConnection(connectionId) {
    const { connection, credential } = this.#activateConnection(connectionId);
    if (connection.state !== 'connected') {
      fail('connection_disconnected', 'This mobile connection is disconnected; the action was not delivered.', {
        connectionId, reason: connection.reason ?? 'disconnected',
      });
    }
    const at = this.#nowIso();
    connection.lastSeenAt = at;
    credential.lastSeenAt = at;
    return { connection, credential };
  }

  #requireScope(credential, scope) {
    if (!credential.scopes.includes(scope)) {
      fail('scope_denied', `This device credential does not have the '${scope}' permission.`, {
        requiredScope: scope, grantedScopes: [...credential.scopes],
      });
    }
  }

  #validateClientCommandId(clientCommandId) {
    if (typeof clientCommandId !== 'string') fail('command_id_invalid', 'clientCommandId must be a string.');
    if (clientCommandId.length === 0 || clientCommandId.length > this.#config.maxClientCommandIdLength
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(clientCommandId)) {
      fail('command_id_invalid', `clientCommandId must match [A-Za-z0-9][A-Za-z0-9._:-]* and be at most ${this.#config.maxClientCommandIdLength} characters.`);
    }
    return clientCommandId;
  }

  #commandKey(deviceId, clientCommandId) { return `${deviceId}\u0000${clientCommandId}`; }

  #publicCommand(record, extra = {}) {
    const executed = record.status === COMMAND_STATUS.EXECUTED && record.receipt !== null;
    return {
      clientCommandId: record.clientCommandId,
      deviceId: record.deviceId,
      kind: record.kind,
      scope: record.scope,
      payload: clone(record.payload),
      status: record.status,
      executed,
      accepted: true,
      acceptedAt: record.acceptedAt,
      updatedAt: record.updatedAt,
      settledAt: record.settledAt ?? null,
      receipt: clone(record.receipt ?? null),
      confirmation: clone(record.confirmation ?? null),
      emergency: clone(record.emergency ?? null),
      duplicate: false,
      ...extra,
    };
  }

  #snapshotView() {
    const at = this.#nowIso();
    return {
      sequence: this.#latestSeq,
      revision: this.#snapshot.revision,
      generatedAt: this.#snapshot.setAt ?? at,
      refreshedAt: at,
      data: clone(this.#snapshot.data),
      stale: false,
    };
  }

  #validateStrongConfirmation({ confirmation, credential, payload }) {
    if (!isRecord(confirmation)) {
      fail('strong_confirmation_required', 'High-impact approvals require a fresh stronger confirmation (passkey, re-authentication, typed phrase or biometric).');
    }
    if (typeof this.#verifyStrongConfirmation !== 'function') {
      fail('strong_confirmation_verifier_missing', 'No strong-confirmation verifier is configured; high-impact approval fails closed.');
    }
    if (!STRONG_CONFIRMATION_METHODS.includes(confirmation.method)) {
      fail('strong_confirmation_invalid', `confirmation.method must be one of ${STRONG_CONFIRMATION_METHODS.join(', ')}.`);
    }
    if (typeof confirmation.proof !== 'string' || confirmation.proof.trim() === '') {
      fail('strong_confirmation_invalid', 'confirmation.proof is required for a high-impact approval.');
    }
    const confirmedAtMs = toMs(confirmation.confirmedAt);
    if (!Number.isFinite(confirmedAtMs)) fail('strong_confirmation_invalid', 'confirmation.confirmedAt must be a timestamp.');
    const now = this.#nowMs();
    if (confirmedAtMs - now > this.#config.futureSkewMs) {
      fail('strong_confirmation_invalid', 'confirmation.confirmedAt is in the future.');
    }
    if (now - confirmedAtMs > this.#config.strongConfirmationMaxAgeMs) {
      fail('strong_confirmation_stale', 'The stronger confirmation is stale; confirm again with a fresh passkey/re-authentication.', {
        ageMs: now - confirmedAtMs, maxAgeMs: this.#config.strongConfirmationMaxAgeMs,
      });
    }
    let verdict;
    try {
      verdict = this.#verifyStrongConfirmation({
        confirmation: { method: confirmation.method, proof: confirmation.proof, confirmedAt: iso(confirmedAtMs) },
        deviceId: credential.deviceId,
        credentialId: credential.credentialId,
        payload: redactSecretsDeep(payload),
      });
    } catch {
      verdict = false;
    }
    const ok = verdict === true || (isRecord(verdict) && verdict.verified === true);
    if (!ok) fail('strong_confirmation_invalid', 'The stronger confirmation could not be verified.');
    // Never retain the raw proof: only the method/time/verification summary.
    return { method: confirmation.method, confirmedAt: iso(confirmedAtMs), verified: true };
  }

  #normalizeEmergencyScope(payload) {
    const scope = payload.scope;
    if (!isRecord(scope)) fail('emergency_scope_invalid', 'emergency_stop payload.scope is required.');
    if (!EMERGENCY_STOP_SCOPE_TYPES.includes(scope.type)) {
      fail('emergency_scope_invalid', `emergency scope.type must be one of ${EMERGENCY_STOP_SCOPE_TYPES.join(', ')}.`);
    }
    if (scope.type === 'account') return { type: 'account', id: null };
    const id = requireText(scope.id, 'emergency_scope_invalid', 'emergency scope.id', { maxLength: 200 });
    return { type: scope.type, id };
  }

  // --- pairing lifecycle ---------------------------------------------------

  /**
   * Desktop → Settings → Remote Control → Pair device. Returns the ephemeral
   * QR payload plus the accessible manual fallback. Neither is a device
   * credential; both are single-use and expire after `pairingTtlMs`.
   */
  beginPairing(input = {}) {
    requirePlainObject(input, 'invalid_input', 'beginPairing input');
    this.#sweep();
    const desktopUserId = requireText(input.desktopUserId, 'invalid_input', 'desktopUserId', { maxLength: 200 });
    const desktopActorId = requireText(input.desktopActorId, 'invalid_input', 'desktopActorId', { maxLength: 200 });
    const scopes = this.#normalizeRequestedScopes(input.scopes);
    const now = this.#nowMs();
    const pairingId = this.#nextId('pair');
    if (this.#challenges.has(pairingId)) fail('id_generation_failed', 'The id factory returned a duplicate pairing id.');

    const qrToken = this.#random(32).toString('base64url');
    let manualCode;
    let manualCodeHash;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const bytes = this.#random(this.#config.manualCodeLength);
      let code = '';
      for (let i = 0; i < bytes.length; i += 1) code += MANUAL_ALPHABET[bytes[i] % MANUAL_ALPHABET.length];
      const hash = sha256Hex(`shall-manual:${code}`);
      if (!this.#manualIndex.has(hash)) { manualCode = code; manualCodeHash = hash; break; }
    }
    if (!manualCode) fail('id_generation_failed', 'Could not generate a unique manual pairing code.');

    const expiresAt = iso(now + this.#config.pairingTtlMs);
    const record = {
      pairingId,
      hostId: this.#hostId,
      desktopUserId,
      desktopActorId,
      requestedScopes: scopes,
      status: PAIRING_STATUS.PENDING,
      createdAt: iso(now),
      expiresAt,
      qrTokenHash: sha256Hex(`shall-qr:${pairingId}:${qrToken}`),
      manualCodeHash,
      manualAttempts: 0,
      claim: null,
      claimedAt: null,
      confirmedAt: null,
      credentialId: null,
      deviceId: null,
    };
    this.#challenges.set(pairingId, record);
    this.#manualIndex.set(manualCodeHash, pairingId);

    const qrPayload = `shall-remote://pair?host=${encodeURIComponent(this.#hostId)}&pairing=${encodeURIComponent(pairingId)}&token=${qrToken}`;
    this.#auditEvent('pairing_created', { pairingId, desktopActorId, requestedScopes: scopes });

    return {
      pairingId,
      hostId: this.#hostId,
      status: record.status,
      requestedScopes: [...scopes],
      createdAt: record.createdAt,
      expiresAt,
      ttlMs: this.#config.pairingTtlMs,
      qrPayload,
      manualCode: formatManualCode(manualCode),
      manualCodeExpiresAt: expiresAt,
      desktopConfirmationRequired: true,
      ephemeral: {
        singleUse: true,
        expiresAt,
        containsPermanentSecret: false,
        note: 'The QR payload contains only this short-lived, single-use challenge and non-secret host/pairing identifiers. It never contains a device credential or Full Admin Access.',
      },
    };
  }

  /**
   * Mobile side of pairing. The caller supplies an identity payload that the
   * injected `verifyIdentity` port must authenticate. Requires matching device
   * details for the later desktop confirmation.
   */
  claimPairing(input = {}) {
    requirePlainObject(input, 'invalid_input', 'claimPairing input');
    this.#sweep();
    const clientKey = typeof input.clientKey === 'string' && input.clientKey.trim() !== '' ? input.clientKey.trim().slice(0, 200) : 'anonymous';
    this.#consumeRate('pairing', clientKey, this.#config.pairingClaimsPerWindow, this.#config.pairingClaimWindowMs);

    const hasQr = typeof input.qrPayload === 'string' && input.qrPayload.length > 0;
    const hasManual = typeof input.manualCode === 'string' && input.manualCode.length > 0;
    if (hasQr === hasManual) fail('invalid_input', 'Provide exactly one pairing proof: qrPayload or manualCode.');

    let record;
    if (hasQr) {
      const parsed = parsePairingQr(input.qrPayload);
      if (parsed.hostId !== this.#hostId) {
        fail('pairing_host_mismatch', 'This QR code belongs to a different desktop host.');
      }
      record = this.#challenges.get(parsed.pairingId);
      if (!record) fail('pairing_not_found', 'Unknown pairing challenge.');
      this.#assertChallengeClaimable(record);
      const candidate = sha256Hex(`shall-qr:${record.pairingId}:${parsed.token}`);
      if (!hashesEqual(candidate, record.qrTokenHash)) fail('pairing_token_invalid', 'The QR pairing token is invalid.');
    } else {
      const normalized = normalizeManualCode(input.manualCode);
      const hash = sha256Hex(`shall-manual:${normalized}`);
      const mappedId = this.#manualIndex.get(hash);
      record = mappedId ? this.#challenges.get(mappedId) : undefined;
      if (!record) {
        const hintId = typeof input.pairingId === 'string' ? input.pairingId : null;
        const hinted = hintId ? this.#challenges.get(hintId) : undefined;
        if (hinted) {
          this.#assertChallengeClaimable(hinted);
          hinted.manualAttempts += 1;
          this.#auditEvent('pairing_claim_failed', { pairingId: hinted.pairingId, reason: 'code_invalid' });
          if (hinted.manualAttempts >= this.#config.manualMaxAttempts) {
            hinted.status = PAIRING_STATUS.LOCKED;
            this.#auditEvent('pairing_locked', { pairingId: hinted.pairingId });
            fail('pairing_locked', 'This pairing challenge is locked after too many failed manual-code attempts.');
          }
          fail('pairing_code_invalid', 'The manual pairing code is invalid.', {
            attemptsRemaining: Math.max(0, this.#config.manualMaxAttempts - hinted.manualAttempts),
          });
        }
        fail('pairing_code_invalid', 'The manual pairing code is invalid.');
      }
      this.#assertChallengeClaimable(record);
    }

    const identity = this.#verifyMobileIdentity(input.identity, {
      pairingId: record.pairingId, hostId: this.#hostId, clientKey,
    });
    const { device, deviceFingerprint } = this.#normalizeDevice(input.device);
    const claimedAt = this.#nowIso();

    record.status = PAIRING_STATUS.CLAIMED;
    record.claimedAt = claimedAt;
    record.claim = { identity, device, deviceFingerprint, claimedAt };
    this.#auditEvent('pairing_claimed', {
      pairingId: record.pairingId, identitySubject: identity.subject, deviceFingerprint,
    });

    return {
      pairingId: record.pairingId,
      hostId: record.hostId,
      status: record.status,
      requestedScopes: [...record.requestedScopes],
      device: clone(device),
      identity: clone(identity),
      deviceFingerprint,
      claimedAt,
      expiresAt: record.expiresAt,
      desktopConfirmationRequired: true,
    };
  }

  /**
   * Desktop confirmation. The desktop actor who created the challenge must
   * echo the claimed identity subject and device fingerprint before a scoped
   * credential is issued. Scope may only shrink from the request; Full Admin
   * is never grantable.
   */
  confirmPairing(input = {}) {
    requirePlainObject(input, 'invalid_input', 'confirmPairing input');
    this.#sweep();
    const pairingId = requireText(input.pairingId, 'invalid_input', 'pairingId', { maxLength: 200 });
    const desktopActorId = requireText(input.desktopActorId, 'invalid_input', 'desktopActorId', { maxLength: 200 });
    const record = this.#challenges.get(pairingId);
    if (!record) fail('pairing_not_found', 'Unknown pairing challenge.');
    if (record.status === PAIRING_STATUS.CONFIRMED) fail('pairing_already_confirmed', 'This pairing challenge was already confirmed; its credential is issued once.');
    if (record.status === PAIRING_STATUS.PENDING) fail('pairing_not_claimed', 'The mobile device has not claimed this pairing challenge yet.');
    this.#assertChallengeClaimable(record, { allowClaimed: true });
    if (record.desktopActorId !== desktopActorId) {
      fail('desktop_actor_mismatch', 'Only the desktop actor who created this pairing challenge can confirm it.');
    }
    const claim = record.claim;
    if (typeof input.deviceFingerprint !== 'string' || input.deviceFingerprint !== claim.deviceFingerprint) {
      fail('device_mismatch', 'The confirmed device details do not match the claimed device.');
    }
    if (typeof input.identitySubject !== 'string' || input.identitySubject !== claim.identity.subject) {
      fail('identity_mismatch', 'The confirmed identity does not match the authenticated mobile identity.');
    }
    const scopes = input.scopes === undefined
      ? [...record.requestedScopes]
      : this.#normalizeGrantScopes(input.scopes, record.requestedScopes);

    let approvalScopeIds = [];
    if (scopes.includes(REMOTE_SCOPES.APPROVE_SCOPED)) {
      if (!Array.isArray(input.approvalScopeIds) || input.approvalScopeIds.length === 0) {
        fail('approval_scope_required', 'Granting approve_scoped requires at least one explicit approvalScopeId.');
      }
      if (input.approvalScopeIds.length > this.#config.maxApprovalScopes) {
        fail('approval_scope_required', `At most ${this.#config.maxApprovalScopes} approval scopes may be granted.`);
      }
      const cleaned = [];
      for (const item of input.approvalScopeIds) {
        if (typeof item !== 'string' || item.trim() === '') fail('invalid_input', 'approvalScopeIds must contain non-empty strings.');
        cleaned.push(item.trim().slice(0, 200));
      }
      approvalScopeIds = [...new Set(cleaned)].sort();
    } else if (Array.isArray(input.approvalScopeIds) && input.approvalScopeIds.length > 0) {
      fail('approval_scope_without_permission', 'approvalScopeIds were provided but approve_scoped is not granted.');
    }

    const now = this.#nowMs();
    const credentialId = this.#nextId('credential');
    const deviceId = this.#nextId('device');
    const credentialSecret = this.#random(32).toString('base64url');
    const credentialHash = sha256Hex(`shall-credential:${credentialSecret}`);
    const label = typeof input.label === 'string' && input.label.trim() !== ''
      ? redactSecrets(input.label.trim()).slice(0, 80)
      : claim.device.name;
    const credential = {
      credentialId,
      credentialHash,
      deviceId,
      pairingId: record.pairingId,
      label,
      device: claim.device,
      identity: claim.identity,
      deviceFingerprint: claim.deviceFingerprint,
      scopes,
      approvalScopeIds,
      issuedAt: iso(now),
      expiresAt: iso(now + this.#config.credentialTtlMs),
      lastSeenAt: null,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
    };
    this.#credentials.set(credentialId, credential);
    this.#credentialByHash.set(credentialHash, credentialId);
    record.status = PAIRING_STATUS.CONFIRMED;
    record.confirmedAt = iso(now);
    record.credentialId = credentialId;
    record.deviceId = deviceId;
    this.#auditEvent('pairing_confirmed', { pairingId, deviceId, credentialId, scopes, approvalScopeIds });

    return {
      pairingId,
      hostId: this.#hostId,
      deviceId,
      credentialId,
      credential: credentialSecret,
      credentialType: 'device',
      label,
      device: clone(claim.device),
      identity: clone(claim.identity),
      deviceFingerprint: claim.deviceFingerprint,
      scopes: [...scopes],
      approvalScopeIds: [...approvalScopeIds],
      issuedAt: credential.issuedAt,
      expiresAt: credential.expiresAt,
      fullAdminGranted: false,
      credentialShownOnce: true,
    };
  }

  cancelPairing(input = {}) {
    requirePlainObject(input, 'invalid_input', 'cancelPairing input');
    this.#sweep();
    const pairingId = requireText(input.pairingId, 'invalid_input', 'pairingId', { maxLength: 200 });
    const desktopActorId = requireText(input.desktopActorId, 'invalid_input', 'desktopActorId', { maxLength: 200 });
    const record = this.#challenges.get(pairingId);
    if (!record) fail('pairing_not_found', 'Unknown pairing challenge.');
    if (record.desktopActorId !== desktopActorId) fail('desktop_actor_mismatch', 'Only the creating desktop actor can cancel this pairing challenge.');
    if (record.status === PAIRING_STATUS.CANCELLED) return this.#pairingView(record);
    if (record.status === PAIRING_STATUS.CONFIRMED) fail('pairing_already_confirmed', 'A confirmed pairing cannot be cancelled; revoke its credential instead.');
    if (record.status === PAIRING_STATUS.EXPIRED || record.status === PAIRING_STATUS.LOCKED) {
      fail('pairing_not_cancellable', `A ${record.status} pairing challenge cannot be cancelled.`);
    }
    record.status = PAIRING_STATUS.CANCELLED;
    record.cancelledAt = this.#nowIso();
    this.#auditEvent('pairing_cancelled', { pairingId });
    return this.#pairingView(record);
  }

  getPairing(pairingId) {
    if (typeof pairingId !== 'string') fail('pairing_not_found', 'Unknown pairing challenge.');
    this.#sweep();
    const record = this.#challenges.get(pairingId);
    if (!record) fail('pairing_not_found', 'Unknown pairing challenge.');
    return this.#pairingView(record);
  }

  listPendingPairings(options = {}) {
    requirePlainObject(options, 'invalid_input', 'listPendingPairings options');
    this.#sweep();
    const actor = options.desktopActorId === undefined ? null : String(options.desktopActorId);
    const out = [];
    for (const record of this.#challenges.values()) {
      if (record.status !== PAIRING_STATUS.PENDING && record.status !== PAIRING_STATUS.CLAIMED) continue;
      if (actor !== null && record.desktopActorId !== actor) continue;
      out.push(this.#pairingView(record));
    }
    return out;
  }

  sweepExpired() {
    const now = this.#nowMs();
    let expiredPairings = 0;
    for (const record of this.#challenges.values()) {
      if ((record.status === PAIRING_STATUS.PENDING || record.status === PAIRING_STATUS.CLAIMED)
        && now >= Date.parse(record.expiresAt)) {
        record.status = PAIRING_STATUS.EXPIRED;
        record.expiredAt = iso(now);
        expiredPairings += 1;
        this.#auditEvent('pairing_expired', { pairingId: record.pairingId });
      }
    }
    let expiredCredentials = 0;
    for (const credential of this.#credentials.values()) {
      if (this.#credentialState(credential, now) === 'expired') expiredCredentials += 1;
    }
    return { expiredPairings, expiredCredentials, at: iso(now) };
  }

  // --- credentials / devices ----------------------------------------------

  listDevices(options = {}) {
    requirePlainObject(options, 'invalid_input', 'listDevices options');
    const includeRevoked = options.includeRevoked !== false;
    const out = [];
    for (const credential of this.#credentials.values()) {
      const view = this.#credentialView(credential);
      if (!includeRevoked && view.state !== 'active') continue;
      out.push(view);
    }
    return out;
  }

  getCredentialView(credentialId) {
    const credential = this.#credentials.get(credentialId);
    if (!credential) fail('credential_not_found', 'Unknown device credential.');
    return this.#credentialView(credential);
  }

  /**
   * Revoke now. Any open connection using this credential becomes disconnected
   * immediately and all further requests on it fail with credential_revoked.
   */
  revokeCredential(input = {}) {
    requirePlainObject(input, 'invalid_input', 'revokeCredential input');
    const credentialId = requireText(input.credentialId, 'invalid_input', 'credentialId', { maxLength: 200 });
    const credential = this.#credentials.get(credentialId);
    if (!credential) fail('credential_not_found', 'Unknown device credential.');
    if (credential.revokedAt) {
      return {
        revoked: true, alreadyRevoked: true, credentialId, deviceId: credential.deviceId,
        revokedAt: credential.revokedAt, connectionsClosed: [],
      };
    }
    const now = this.#nowIso();
    credential.revokedAt = now;
    credential.revokedBy = typeof input.by === 'string' && input.by.trim() !== '' ? input.by.trim().slice(0, 120) : 'desktop';
    credential.revokeReason = typeof input.reason === 'string' ? redactSecrets(input.reason).slice(0, 200) : null;
    const connectionsClosed = [];
    for (const connection of this.#connections.values()) {
      if (connection.credentialId !== credentialId || connection.state !== 'connected') continue;
      connection.state = 'disconnected';
      connection.disconnectedAt = now;
      connection.reason = 'credential_revoked';
      connection.lastSeenAt = now;
      connectionsClosed.push(connection.connectionId);
    }
    this.#auditEvent('credential_revoked', { credentialId, deviceId: credential.deviceId, connectionsClosed });
    return {
      revoked: true, alreadyRevoked: false, credentialId, deviceId: credential.deviceId,
      revokedAt: now, connectionsClosed,
    };
  }

  revokeDevice(input = {}) {
    requirePlainObject(input, 'invalid_input', 'revokeDevice input');
    const deviceId = requireText(input.deviceId, 'invalid_input', 'deviceId', { maxLength: 200 });
    const matching = [...this.#credentials.values()].filter((credential) => credential.deviceId === deviceId);
    if (matching.length === 0) fail('device_not_found', 'Unknown paired device.');
    const revokedCredentialIds = [];
    const connectionsClosed = [];
    for (const credential of matching) {
      const result = this.revokeCredential({ credentialId: credential.credentialId, by: input.by, reason: input.reason });
      if (!result.alreadyRevoked) revokedCredentialIds.push(credential.credentialId);
      connectionsClosed.push(...result.connectionsClosed);
    }
    return { revoked: true, deviceId, revokedCredentialIds, connectionsClosed };
  }

  // --- connections, events, snapshots --------------------------------------

  /** Authenticate a device credential and open a live mobile connection. */
  connect(input = {}) {
    requirePlainObject(input, 'invalid_input', 'connect input');
    const secret = requireText(input.credential, 'credential_invalid', 'credential', { maxLength: 500 });
    const credentialId = this.#credentialByHash.get(sha256Hex(`shall-credential:${secret}`));
    if (!credentialId) fail('credential_invalid', 'Unknown device credential.');
    const credential = this.#credentials.get(credentialId);
    const state = this.#credentialState(credential);
    if (state === 'revoked') fail('credential_revoked', 'This device credential was revoked.');
    if (state === 'expired') fail('credential_expired', 'This device credential has expired. Pair the device again.');
    const now = this.#nowIso();
    const connectionId = this.#nextId('connection');
    if (this.#connections.has(connectionId)) fail('id_generation_failed', 'The id factory returned a duplicate connection id.');
    const connection = {
      connectionId,
      credentialId,
      deviceId: credential.deviceId,
      state: 'connected',
      connectedAt: now,
      reconnectedAt: null,
      disconnectedAt: null,
      reason: null,
      lastAckSeq: 0,
      lastSeenAt: now,
    };
    this.#connections.set(connectionId, connection);
    credential.lastSeenAt = now;
    this.#auditEvent('connection_opened', { connectionId, deviceId: credential.deviceId });
    return {
      connectionId,
      deviceId: credential.deviceId,
      scopes: [...credential.scopes],
      approvalScopeIds: [...credential.approvalScopeIds],
      state: 'connected',
      connectedAt: now,
      credentialExpiresAt: credential.expiresAt,
    };
  }

  disconnect(connectionId, reason = 'client_disconnected') {
    if (typeof connectionId !== 'string' || connectionId.trim() === '') fail('connection_not_found', 'connectionId is required.');
    const connection = this.#connections.get(connectionId);
    if (!connection) fail('connection_not_found', 'Unknown mobile connection.');
    if (connection.state === 'connected') {
      connection.state = 'disconnected';
      connection.disconnectedAt = this.#nowIso();
      connection.reason = redactSecrets(String(reason)).slice(0, 120);
      connection.lastSeenAt = connection.disconnectedAt;
      this.#auditEvent('connection_closed', { connectionId, deviceId: connection.deviceId, reason: connection.reason });
    }
    return this.#connectionView(connection);
  }

  getConnection(connectionId) {
    const connection = this.#connections.get(connectionId);
    if (!connection) fail('connection_not_found', 'Unknown mobile connection.');
    return this.#connectionView(connection);
  }

  /** Host-side update of the view/state snapshot returned to clients. */
  setSnapshot(data = {}) {
    requirePlainObject(data, 'invalid_input', 'snapshot data');
    this.#snapshot = {
      data: redactSecretsDeep(clone(data)),
      revision: this.#snapshot.revision + 1,
      setAt: this.#nowIso(),
    };
    this.#auditEvent('snapshot_updated', { revision: this.#snapshot.revision });
    return { revision: this.#snapshot.revision, sequence: this.#latestSeq, generatedAt: this.#snapshot.setAt };
  }

  getSnapshot(input = {}) {
    requirePlainObject(input, 'invalid_input', 'getSnapshot input');
    const { credential } = this.#requireActiveConnection(input.connectionId);
    this.#requireScope(credential, REMOTE_SCOPES.VIEW);
    return this.#snapshotView();
  }

  /** Host-side sequenced event publisher. Payloads are secret-redacted. */
  publishEvent(input = {}) {
    requirePlainObject(input, 'invalid_input', 'publishEvent input');
    const type = requireText(input.type, 'event_invalid', 'event.type', { maxLength: 120 });
    const payload = input.payload === undefined ? {} : requirePlainObject(input.payload, 'event_invalid', 'event.payload');
    this.#latestSeq += 1;
    const event = {
      seq: this.#latestSeq,
      type,
      payload: redactSecretsDeep(clone(payload)),
      publishedAt: this.#nowIso(),
    };
    this.#events.push(event);
    while (this.#events.length > this.#config.eventBufferSize) this.#events.shift();
    this.#auditEvent('event_published', { seq: event.seq, type });
    return clone(event);
  }

  /**
   * Reconnect (or sync) a connection: replay events after `lastAckSeq` in
   * ascending sequence order, detect retention gaps, and always refresh the
   * view with the current snapshot. A gap requires the snapshot resync — missed
   * events are never silently skipped or reordered.
   */
  reconnect(input = {}) {
    requirePlainObject(input, 'invalid_input', 'reconnect input');
    const { connection, credential } = this.#activateConnection(input.connectionId);
    const now = this.#nowIso();
    if (connection.state !== 'connected') {
      connection.state = 'connected';
      connection.reconnectedAt = now;
      connection.disconnectedAt = null;
      connection.reason = null;
    }
    connection.lastSeenAt = now;
    credential.lastSeenAt = now;

    const lastAckSeq = input.lastAckSeq === undefined ? connection.lastAckSeq : input.lastAckSeq;
    if (!Number.isInteger(lastAckSeq) || lastAckSeq < 0 || lastAckSeq > this.#latestSeq) {
      fail('sequence_invalid', 'lastAckSeq must be an integer between 0 and the latest published sequence.', {
        lastAckSeq, latestSeq: this.#latestSeq,
      });
    }

    const viewAllowed = credential.scopes.includes(REMOTE_SCOPES.VIEW);
    const base = {
      ok: true,
      connectionId: connection.connectionId,
      deviceId: connection.deviceId,
      state: 'connected',
      reconnectedAt: now,
      viewAvailable: viewAllowed,
      fromSeq: lastAckSeq,
      toSeq: this.#latestSeq,
      latestSeq: this.#latestSeq,
    };
    if (!viewAllowed) {
      return {
        ...base,
        replayed: [],
        replayedCount: 0,
        gap: false,
        resyncRequired: false,
        firstAvailableSeq: this.#events[0]?.seq ?? this.#latestSeq + 1,
        snapshot: null,
        viewRefreshed: false,
      };
    }

    const firstAvailableSeq = this.#events.length ? this.#events[0].seq : this.#latestSeq + 1;
    let gap = false;
    let replayed = [];
    if (lastAckSeq < this.#latestSeq) {
      gap = firstAvailableSeq > lastAckSeq + 1;
      if (!gap) {
        replayed = this.#events.filter((event) => event.seq > lastAckSeq).map((event) => clone(event));
        // Defensive: if the retained slice is not contiguous, treat it as a gap.
        for (let i = 0; i < replayed.length; i += 1) {
          if (replayed[i].seq !== lastAckSeq + 1 + i) { gap = true; break; }
        }
        if (replayed.length !== this.#latestSeq - lastAckSeq) gap = true;
        if (gap) replayed = [];
      }
    }
    if (gap) {
      this.#auditEvent('events_gap', { connectionId: connection.connectionId, fromSeq: lastAckSeq, firstAvailableSeq, latestSeq: this.#latestSeq });
    }
    return {
      ...base,
      replayed,
      replayedCount: replayed.length,
      gap,
      resyncRequired: gap,
      firstAvailableSeq,
      snapshot: this.#snapshotView(),
      viewRefreshed: true,
    };
  }

  /** Monotonic acknowledgement of delivered events by the mobile client. */
  acknowledgeEvents(input = {}) {
    requirePlainObject(input, 'invalid_input', 'acknowledgeEvents input');
    const { connection, credential } = this.#requireActiveConnection(input.connectionId);
    this.#requireScope(credential, REMOTE_SCOPES.VIEW);
    const seq = input.seq;
    if (!Number.isInteger(seq) || seq < 0 || seq > this.#latestSeq) {
      fail('sequence_invalid', 'seq must be an integer between 0 and the latest published sequence.', { seq, latestSeq: this.#latestSeq });
    }
    const previous = connection.lastAckSeq;
    if (seq > previous) connection.lastAckSeq = seq;
    return {
      connectionId: connection.connectionId,
      acknowledgedSeq: connection.lastAckSeq,
      previousSeq: previous,
      advanced: connection.lastAckSeq > previous,
      remaining: Math.max(0, this.#latestSeq - connection.lastAckSeq),
    };
  }

  // --- commands ------------------------------------------------------------

  /**
   * Submit a mobile command. Exactly one record per (device, clientCommandId)
   * is ever accepted: a retry with the same payload returns the existing
   * record with `duplicate: true`; the same id with a different payload is
   * rejected. Command acceptance is NOT execution — see acknowledgeCommand.
   */
  submitCommand(input = {}) {
    requirePlainObject(input, 'invalid_input', 'submitCommand input');
    const { connection, credential } = this.#requireActiveConnection(input.connectionId);
    const clientCommandId = this.#validateClientCommandId(input.clientCommandId);
    const kind = input.kind;
    if (typeof kind !== 'string' || !COMMAND_KIND_LIST.includes(kind)) {
      fail('command_kind_invalid', `kind must be one of ${COMMAND_KIND_LIST.join(', ')}.`);
    }
    const payload = input.payload === undefined ? {} : requirePlainObject(input.payload, 'invalid_input', 'payload');
    const fingerprint = sha256Hex(canonicalJson({ kind, payload }));
    const key = this.#commandKey(connection.deviceId, clientCommandId);
    const existing = this.#commands.get(key);
    if (existing) {
      if (existing.payloadFingerprint !== fingerprint) {
        fail('client_command_id_conflict', 'This clientCommandId was already used with a different command payload.', { clientCommandId });
      }
      this.#auditEvent('command_duplicate', { deviceId: connection.deviceId, clientCommandId, kind });
      return this.#publicCommand(existing, { duplicate: true });
    }

    const requiredScope = COMMAND_SCOPE[kind];
    this.#requireScope(credential, requiredScope);

    // Emergency stop must not be blocked by ordinary command rate limits.
    if (kind !== COMMAND_KINDS.EMERGENCY_STOP) {
      this.#consumeRate('command', connection.deviceId, this.#config.commandsPerWindow, this.#config.commandWindowMs);
    }
    if (kind === COMMAND_KINDS.APPROVE_SCOPED) {
      this.#consumeRate('approval', connection.deviceId, this.#config.approvalsPerWindow, this.#config.approvalWindowMs);
    }

    let confirmationSummary = null;
    let emergency = null;

    if (kind === COMMAND_KINDS.SUBMIT_PROMPT) {
      if (typeof payload.prompt !== 'string' || payload.prompt.trim() === '') {
        fail('invalid_prompt', 'submit_prompt payload.prompt must be a non-empty string.');
      }
      if (payload.prompt.length > this.#config.maxPromptChars) {
        fail('prompt_too_long', `payload.prompt must be at most ${this.#config.maxPromptChars} characters.`);
      }
    } else if (kind === COMMAND_KINDS.APPROVE_SCOPED) {
      const approvalId = requireText(payload.approvalId, 'approval_invalid', 'payload.approvalId', { maxLength: 200 });
      if (typeof payload.scopeId !== 'string' || !credential.approvalScopeIds.includes(payload.scopeId)) {
        fail('approval_out_of_scope', 'This approval scope was not granted to the credential.', {
          scopeId: typeof payload.scopeId === 'string' ? payload.scopeId : null,
          grantedApprovalScopeIds: [...credential.approvalScopeIds],
        });
      }
      const risk = String(payload.risk ?? payload.riskLevel ?? '').toLowerCase();
      const highImpact = payload.highImpact === true
        || risk === 'high' || risk === 'critical'
        || HIGH_IMPACT_ACTION_KINDS.includes(payload.actionKind);
      if (highImpact) {
        confirmationSummary = this.#validateStrongConfirmation({
          confirmation: input.confirmation, credential, payload: { approvalId, scopeId: payload.scopeId, actionKind: payload.actionKind ?? null, risk: risk || null },
        });
      }
    } else if (kind === COMMAND_KINDS.EMERGENCY_STOP) {
      const scope = this.#normalizeEmergencyScope(payload);
      emergency = {
        scope,
        receivedByHost: true,
        pendingHostReceipt: true,
        executed: false,
        remoteWakeSupported: false,
        offlineEmergencyStopGuaranteed: false,
        statement: EMERGENCY_STOP_HONESTY.statement,
      };
    }

    const at = this.#nowIso();
    const record = {
      clientCommandId,
      deviceId: connection.deviceId,
      credentialId: credential.credentialId,
      kind,
      scope: requiredScope,
      payload: redactSecretsDeep(clone(payload)),
      payloadFingerprint: fingerprint,
      status: COMMAND_STATUS.PENDING,
      acceptedAt: at,
      updatedAt: at,
      settledAt: null,
      receipt: null,
      confirmation: confirmationSummary,
      emergency,
    };
    this.#commands.set(key, record);
    this.#commandOrder.push(key);
    const overflow = this.#commandOrder.length - 5000;
    if (overflow > 0) {
      for (let i = 0; i < overflow; i += 1) this.#commands.delete(this.#commandOrder.shift());
    }
    this.#auditEvent('command_accepted', {
      deviceId: record.deviceId, clientCommandId, kind, scope: requiredScope, highImpact: confirmationSummary !== null,
      emergencyScope: emergency ? emergency.scope : null,
    });
    return this.#publicCommand(record);
  }

  /**
   * Host-side execution receipt. Only this call can move a command to
   * `executed`; the `executed` outcome requires a non-null receipt. Settling a
   * command publishes a `command.settled` event so reconnected clients learn
   * the result by sequence replay.
   */
  acknowledgeCommand(input = {}) {
    requirePlainObject(input, 'invalid_input', 'acknowledgeCommand input');
    const deviceId = requireText(input.deviceId, 'invalid_input', 'deviceId', { maxLength: 200 });
    const clientCommandId = this.#validateClientCommandId(input.clientCommandId);
    const outcome = input.outcome === undefined ? COMMAND_STATUS.EXECUTED : input.outcome;
    const allowed = [COMMAND_STATUS.EXECUTED, COMMAND_STATUS.FAILED, COMMAND_STATUS.REJECTED, COMMAND_STATUS.CANCELLED];
    if (!allowed.includes(outcome)) fail('invalid_input', `outcome must be one of ${allowed.join(', ')}.`);
    const key = this.#commandKey(deviceId, clientCommandId);
    const record = this.#commands.get(key);
    if (!record) fail('command_not_found', 'No command exists for this device and clientCommandId.');
    if (record.status !== COMMAND_STATUS.PENDING) {
      if (record.status === outcome) return this.#publicCommand(record, { duplicate: true });
      fail('command_already_settled', `This command is already settled as ${record.status}.`);
    }
    const receipt = input.receipt === undefined ? null : input.receipt;
    if (outcome === COMMAND_STATUS.EXECUTED) {
      const hasReceipt = receipt !== null && receipt !== undefined
        && !(typeof receipt === 'string' && receipt.trim() === '')
        && !(isRecord(receipt) && Object.keys(receipt).length === 0);
      if (!hasReceipt) fail('receipt_required', 'Marking a command executed requires a host receipt.');
    }
    const at = this.#nowIso();
    record.status = outcome;
    record.updatedAt = at;
    record.settledAt = at;
    record.receipt = receipt === null || receipt === undefined ? null : redactSecretsDeep(clone(receipt));
    record.detail = input.detail === undefined ? null : redactSecrets(String(input.detail)).slice(0, 400);
    if (record.emergency) {
      record.emergency.pendingHostReceipt = false;
      record.emergency.executed = outcome === COMMAND_STATUS.EXECUTED;
      record.emergency.outcome = outcome;
    }
    this.#auditEvent('command_settled', { deviceId, clientCommandId, outcome });
    this.publishEvent({
      type: 'command.settled',
      payload: {
        deviceId,
        clientCommandId,
        outcome,
        executed: outcome === COMMAND_STATUS.EXECUTED,
        receipt: record.receipt,
      },
    });
    return this.#publicCommand(record);
  }

  /**
   * Client-facing command status. When the connection is down, an unconfirmed
   * command is reported as `not_confirmed` — never as executed. Executed is
   * only ever derived from a host receipt.
   */
  getCommandView(input = {}) {
    requirePlainObject(input, 'invalid_input', 'getCommandView input');
    const connectionId = input.connectionId;
    const connection = this.#connections.get(connectionId);
    if (!connection) fail('connection_not_found', 'Unknown mobile connection.');
    const clientCommandId = input.clientCommandId;
    const record = this.#commands.get(this.#commandKey(connection.deviceId, clientCommandId));
    const credential = this.#credentials.get(connection.credentialId);
    const connectedNow = connection.state === 'connected' && this.#credentialState(credential) === 'active';
    if (!record) {
      return {
        found: false,
        clientCommandId,
        deviceId: connection.deviceId,
        status: 'not_received',
        displayStatus: COMMAND_DISPLAY_STATUS.NOT_SENT,
        executed: false,
        connected: connectedNow,
        receipt: null,
        message: 'The desktop host has not received this command.',
      };
    }
    const executed = record.status === COMMAND_STATUS.EXECUTED && record.receipt !== null;
    let displayStatus;
    let message;
    if (executed) {
      displayStatus = COMMAND_DISPLAY_STATUS.EXECUTED;
      message = 'The desktop host confirmed this command executed.';
    } else if (record.status === COMMAND_STATUS.PENDING) {
      if (connectedNow) {
        displayStatus = COMMAND_DISPLAY_STATUS.PENDING_HOST_RECEIPT;
        message = 'Received by the desktop host; awaiting its execution receipt.';
      } else {
        displayStatus = COMMAND_DISPLAY_STATUS.NOT_CONFIRMED;
        message = 'The connection was lost before the desktop host confirmed this command. It is not shown as executed.';
      }
    } else {
      displayStatus = record.status;
      message = `The desktop host reported this command as ${record.status}.`;
    }
    return {
      found: true,
      clientCommandId,
      deviceId: connection.deviceId,
      status: record.status,
      displayStatus,
      executed,
      connected: connectedNow,
      receipt: clone(record.receipt ?? null),
      emergency: clone(record.emergency ?? null),
      message,
    };
  }

  listCommands(options = {}) {
    requirePlainObject(options, 'invalid_input', 'listCommands options');
    const filterDevice = options.deviceId === undefined ? null : String(options.deviceId);
    const out = [];
    for (const key of this.#commandOrder) {
      const record = this.#commands.get(key);
      if (!record) continue;
      if (filterDevice !== null && record.deviceId !== filterDevice) continue;
      out.push(this.#publicCommand(record));
    }
    return out;
  }

  getAuditLog(options = {}) {
    requirePlainObject(options, 'invalid_input', 'getAuditLog options');
    const limit = options.limit === undefined ? this.#audit.length : options.limit;
    if (!Number.isInteger(limit) || limit < 0) fail('invalid_input', 'limit must be a non-negative integer.');
    return clone(this.#audit.slice(Math.max(0, this.#audit.length - limit)));
  }

  stats() {
    const now = this.#nowMs();
    let activeCredentials = 0;
    for (const credential of this.#credentials.values()) if (this.#credentialState(credential, now) === 'active') activeCredentials += 1;
    let connectedConnections = 0;
    for (const connection of this.#connections.values()) {
      const credential = this.#credentials.get(connection.credentialId);
      if (connection.state === 'connected' && this.#credentialState(credential, now) === 'active') connectedConnections += 1;
    }
    let pendingPairings = 0;
    for (const record of this.#challenges.values()) {
      if (record.status === PAIRING_STATUS.PENDING || record.status === PAIRING_STATUS.CLAIMED) pendingPairings += 1;
    }
    return {
      hostId: this.#hostId,
      at: iso(now),
      pairingCount: this.#challenges.size,
      pendingPairings,
      credentialCount: this.#credentials.size,
      activeCredentials,
      connectionCount: this.#connections.size,
      connectedConnections,
      eventBufferCount: this.#events.length,
      latestSeq: this.#latestSeq,
      snapshotRevision: this.#snapshot.revision,
      commandCount: this.#commands.size,
      auditCount: this.#audit.length,
      secretStorage: {
        credentials: 'sha256-hash',
        pairingQrTokens: 'sha256-hash',
        manualCodes: 'sha256-hash',
        rawCredentialReturnedOnce: true,
      },
    };
  }
}

export function createRemoteControlService(options) {
  return new RemoteControlService(options);
}

// ---------------------------------------------------------------------------
// Mobile client helper: offline outbox, dedupe, reconnect replay, view refresh
// ---------------------------------------------------------------------------

/**
 * Deterministic client-side coordinator for the D3 mobile flows. It owns no
 * secret storage beyond the credential passed to `attach` (the real app keeps
 * that in platform secure storage). It exists to prove, and make reusable:
 *   - offline submissions wait in a local outbox and are never shown executed;
 *   - reconnect replays missed events in sequence order and refreshes the view
 *     from the snapshot (gaps require the snapshot resync);
 *   - replaying outbox commands reuses the same clientCommandIds, so host-side
 *     dedupe prevents duplicate actions;
 *   - disconnected unconfirmed commands display as `not_confirmed`.
 */
export class MobileRemoteClient {
  #service;
  #now;
  #idFactory;
  #credential = null;
  #connectionId = null;
  #deviceId = null;
  #online = false;
  #lastAckSeq = 0;
  #outbox = new Map();
  #commands = new Map();
  #snapshot = null;
  #snapshotSequence = 0;
  #snapshotRevision = 0;
  #viewStale = true;
  #resyncRequired = false;
  #lastGap = false;
  #idSeq = 0;

  constructor(options = {}) {
    requirePlainObject(options, 'invalid_config', 'MobileRemoteClient options');
    if (!options.service || typeof options.service.connect !== 'function') {
      fail('invalid_config', 'MobileRemoteClient requires a RemoteControlService instance.');
    }
    this.#service = options.service;
    this.#now = options.now === undefined ? () => Date.now() : options.now;
    if (typeof this.#now !== 'function') fail('invalid_config', 'now must be a function.');
    this.#idFactory = options.idFactory === undefined ? null : options.idFactory;
    if (this.#idFactory !== null && typeof this.#idFactory !== 'function') fail('invalid_config', 'idFactory must be a function.');
  }

  get connectionId() { return this.#connectionId; }
  get online() { return this.#online; }
  get lastAckSeq() { return this.#lastAckSeq; }
  get viewStale() { return this.#viewStale; }
  get resyncRequired() { return this.#resyncRequired; }

  #nowIso() {
    const value = this.#now();
    const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) fail('invalid_clock', 'The injected clock returned an invalid time.');
    return iso(ms);
  }

  newCommandId(prefix = 'cmd') {
    if (this.#idFactory) return this.#idFactory(prefix);
    this.#idSeq += 1;
    return `${prefix}-${randomUUID()}-${this.#idSeq}`;
  }

  /** Authenticate with a device credential, open a connection and load a fresh snapshot when allowed. */
  attach(credential) {
    const connected = this.#service.connect({ credential });
    this.#credential = credential;
    this.#connectionId = connected.connectionId;
    this.#deviceId = connected.deviceId;
    this.#online = true;
    this.#lastAckSeq = 0;
    this.#viewStale = true;
    this.#resyncRequired = false;
    this.#lastGap = false;
    this.#outbox.clear();
    this.#commands.clear();
    this.#snapshot = null;
    this.#snapshotSequence = 0;
    this.#snapshotRevision = 0;
    let snapshotLoaded = false;
    if (connected.scopes.includes(REMOTE_SCOPES.VIEW)) {
      const snapshot = this.#service.getSnapshot({ connectionId: this.#connectionId });
      this.#applySnapshot(snapshot);
      if (snapshot.sequence > 0) {
        this.#service.acknowledgeEvents({ connectionId: this.#connectionId, seq: snapshot.sequence });
        this.#lastAckSeq = snapshot.sequence;
      }
      snapshotLoaded = true;
    }
    return { ...connected, snapshotLoaded, viewStale: this.#viewStale };
  }

  #applySnapshot(snapshot) {
    this.#snapshot = clone(snapshot.data);
    this.#snapshotSequence = snapshot.sequence;
    this.#snapshotRevision = snapshot.revision;
    this.#viewStale = false;
    this.#resyncRequired = false;
    this.#lastGap = false;
  }

  /** Simulate the mobile going offline (or a dropped network). */
  suspend(reason = 'client_network_lost') {
    if (!this.#connectionId) fail('client_not_attached', 'Attach a credential before suspending.');
    let connection = null;
    try {
      connection = this.#service.disconnect(this.#connectionId, reason);
    } catch (error) {
      if (!(error instanceof RemoteControlError) || error.code !== 'connection_not_found') throw error;
    }
    this.#online = false;
    this.#viewStale = true;
    return { connectionId: this.#connectionId, online: false, viewStale: true, connection };
  }

  #localFingerprint(kind, payload) { return sha256Hex(canonicalJson({ kind, payload })); }

  #queueOffline(entry) {
    this.#outbox.set(entry.clientCommandId, entry);
    const existing = this.#commands.get(entry.clientCommandId) ?? {};
    this.#commands.set(entry.clientCommandId, {
      ...existing,
      clientCommandId: entry.clientCommandId,
      kind: entry.kind,
      ...(entry.payloadFingerprint ? { payloadFingerprint: entry.payloadFingerprint } : {}),
      localStatus: 'pending_offline',
      status: 'pending_offline',
      executed: false,
      receipt: null,
      duplicate: false,
      queuedAt: entry.queuedAt,
      updatedAt: entry.queuedAt,
      errorCode: null,
    });
  }

  #offlineSubmitResult(entry, extra = {}) {
    const now = this.#nowIso();
    const emergency = entry.kind === COMMAND_KINDS.EMERGENCY_STOP ? {
      ...EMERGENCY_STOP_HONESTY,
      receivedByHost: false,
      pendingHostReceipt: false,
      executed: false,
      queuedOnDevice: true,
      delivered: false,
      queuedAt: entry.queuedAt ?? now,
      statement: `Queued on this device only. ${EMERGENCY_STOP_HONESTY.statement}`,
    } : null;
    return {
      clientCommandId: entry.clientCommandId,
      kind: entry.kind,
      accepted: false,
      queuedOffline: true,
      delivered: false,
      executed: false,
      status: 'pending_offline',
      queuedAt: entry.queuedAt ?? now,
      emergency,
      ...extra,
    };
  }

  /**
   * Submit a command. While offline it goes into the local outbox with status
   * `pending_offline` and is not delivered or executed. While online it calls
   * the host and reports the host's pending record (never optimistic execution).
   */
  submit(input = {}) {
    requirePlainObject(input, 'invalid_input', 'submit input');
    if (!this.#connectionId) fail('client_not_attached', 'Attach a credential before submitting a command.');
    const { clientCommandId, kind } = input;
    if (typeof clientCommandId !== 'string' || clientCommandId.length === 0 || clientCommandId.length > 160) {
      fail('command_id_invalid', 'clientCommandId must be a non-empty string of at most 160 characters.');
    }
    if (!COMMAND_KIND_LIST.includes(kind)) fail('command_kind_invalid', `kind must be one of ${COMMAND_KIND_LIST.join(', ')}.`);
    const payload = input.payload === undefined ? {} : input.payload;
    if (!isRecord(payload)) fail('invalid_input', 'payload must be a plain object.');
    const fingerprint = this.#localFingerprint(kind, payload);

    const existingLocal = this.#commands.get(clientCommandId);
    if (existingLocal && existingLocal.kind !== kind) {
      fail('client_command_id_conflict', 'This clientCommandId was already used for a different command.');
    }
    if (existingLocal && existingLocal.payloadFingerprint && existingLocal.payloadFingerprint !== fingerprint) {
      fail('client_command_id_conflict', 'This clientCommandId was already used with a different payload.');
    }
    if (existingLocal && existingLocal.executed === true) {
      return this.#decorate(existingLocal);
    }
    if (this.#online && this.#outbox.has(clientCommandId)) {
      // A queued offline command is flushed on reconnect; do not send it out of order.
      return this.#offlineSubmitResult(this.#outbox.get(clientCommandId));
    }

    const entry = {
      clientCommandId, kind, payload: clone(payload),
      confirmation: input.confirmation === undefined ? undefined : clone(input.confirmation),
      payloadFingerprint: fingerprint,
      queuedAt: this.#nowIso(),
    };
    if (!this.#online) {
      this.#queueOffline(entry);
      return this.#offlineSubmitResult(entry);
    }

    try {
      const record = this.#service.submitCommand({
        connectionId: this.#connectionId,
        clientCommandId, kind, payload,
        confirmation: entry.confirmation,
      });
      this.#absorb(record, fingerprint);
      return record;
    } catch (error) {
      if (error instanceof RemoteControlError && (error.code === 'connection_disconnected' || error.code === 'connection_not_found')) {
        this.#online = false;
        this.#queueOffline(entry);
        return this.#offlineSubmitResult(entry, { reason: 'connection_lost' });
      }
      if (error instanceof RemoteControlError && (error.code === 'credential_revoked' || error.code === 'credential_expired')) {
        this.#online = false;
        this.#commands.set(clientCommandId, {
          clientCommandId, kind, payloadFingerprint: fingerprint, localStatus: 'blocked',
          status: 'blocked', executed: false, receipt: null, errorCode: error.code,
          updatedAt: this.#nowIso(),
        });
      }
      throw error;
    }
  }

  #absorb(record, fingerprint) {
    const previous = this.#commands.get(record.clientCommandId) ?? {};
    const executed = record.status === COMMAND_STATUS.EXECUTED && record.receipt !== null && record.receipt !== undefined;
    this.#commands.set(record.clientCommandId, {
      clientCommandId: record.clientCommandId,
      kind: record.kind,
      payloadFingerprint: previous.payloadFingerprint ?? fingerprint ?? null,
      localStatus: 'submitted',
      status: record.status,
      executed,
      receipt: clone(record.receipt ?? null),
      duplicate: record.duplicate === true,
      updatedAt: record.updatedAt ?? this.#nowIso(),
      confirmation: clone(record.confirmation ?? null),
      emergency: clone(record.emergency ?? null),
      errorCode: null,
    });
  }

  #decorate(record) {
    const rec = clone(record);
    let displayStatus;
    if (rec.localStatus === 'pending_offline') displayStatus = COMMAND_DISPLAY_STATUS.WAITING_FOR_CONNECTION;
    else if (rec.status === COMMAND_STATUS.EXECUTED && rec.receipt !== null && rec.receipt !== undefined) displayStatus = COMMAND_DISPLAY_STATUS.EXECUTED;
    else if (rec.status === COMMAND_STATUS.PENDING) displayStatus = this.#online ? COMMAND_DISPLAY_STATUS.PENDING_HOST_RECEIPT : COMMAND_DISPLAY_STATUS.NOT_CONFIRMED;
    else if (rec.localStatus === 'blocked') displayStatus = COMMAND_DISPLAY_STATUS.NOT_CONFIRMED;
    else displayStatus = rec.status ?? COMMAND_DISPLAY_STATUS.WAITING_FOR_CONNECTION;
    const executed = displayStatus === COMMAND_DISPLAY_STATUS.EXECUTED && rec.receipt !== null && rec.receipt !== undefined;
    let message;
    if (displayStatus === COMMAND_DISPLAY_STATUS.EXECUTED) message = 'The desktop host confirmed this command executed.';
    else if (displayStatus === COMMAND_DISPLAY_STATUS.WAITING_FOR_CONNECTION) message = 'Waiting in the local outbox for a connection. The host has not received it.';
    else if (displayStatus === COMMAND_DISPLAY_STATUS.PENDING_HOST_RECEIPT) message = 'Received by the desktop host; awaiting its execution receipt.';
    else if (displayStatus === COMMAND_DISPLAY_STATUS.NOT_CONFIRMED) message = 'The connection is down before a host confirmation. This command is not shown as executed.';
    else message = `The desktop host reported this command as ${displayStatus}.`;
    return { ...rec, displayStatus, executed, connected: this.#online, message };
  }

  viewCommands() {
    return [...this.#commands.values()].map((record) => this.#decorate(record));
  }

  viewSnapshot() {
    return {
      data: clone(this.#snapshot),
      sequence: this.#snapshotSequence ?? 0,
      revision: this.#snapshotRevision ?? 0,
      stale: this.#viewStale,
      resyncRequired: this.#resyncRequired,
    };
  }

  /**
   * Reconnect after a drop: replay events in sequence order, apply the fresh
   * snapshot (a gap requires and receives the snapshot resync), then flush
   * outbox commands with their original clientCommandIds so host dedupe holds.
   */
  reconnect(options = {}) {
    requirePlainObject(options, 'invalid_input', 'reconnect options');
    if (!this.#connectionId) fail('client_not_attached', 'Attach a credential before reconnecting.');
    let response;
    try {
      response = this.#service.reconnect({
        connectionId: this.#connectionId,
        lastAckSeq: options.lastAckSeq === undefined ? this.#lastAckSeq : options.lastAckSeq,
      });
    } catch (error) {
      if (error instanceof RemoteControlError && (error.code === 'credential_revoked' || error.code === 'credential_expired')) {
        this.#online = false;
        this.#viewStale = true;
        for (const rec of this.#commands.values()) {
          if (rec.status === COMMAND_STATUS.PENDING || rec.localStatus === 'pending_offline') {
            rec.localStatus = 'blocked';
            rec.errorCode = error.code;
          }
        }
      }
      throw error;
    }
    this.#online = true;
    let applied = 0;
    const commandEvents = [];
    if (response.viewAvailable === false) {
      // Emergency-stop-only credential: reconnect succeeds without view data.
    } else {
      const snapshot = response.snapshot;
      if (snapshot) {
        this.#applySnapshot(snapshot);
        applied = 1;
      }
      if (!response.gap) {
        for (const event of response.replayed) {
          this.#applyEvent(event, commandEvents);
        }
      }
      this.#lastGap = response.gap === true;
      this.#resyncRequired = false; // snapshot applied above
      const ackTo = Math.max(this.#lastAckSeq, response.toSeq ?? this.#lastAckSeq);
      if (ackTo > this.#lastAckSeq) {
        this.#service.acknowledgeEvents({ connectionId: this.#connectionId, seq: ackTo });
        this.#lastAckSeq = ackTo;
      }
    }

    const flushed = [];
    const flushErrors = [];
    for (const [id, entry] of [...this.#outbox.entries()]) {
      try {
        const record = this.#service.submitCommand({
          connectionId: this.#connectionId,
          clientCommandId: id,
          kind: entry.kind,
          payload: entry.payload,
          confirmation: entry.confirmation,
        });
        this.#absorb(record, entry.payloadFingerprint);
        this.#outbox.delete(id);
        flushed.push(id);
      } catch (error) {
        if (error instanceof RemoteControlError && error.code === 'connection_disconnected') {
          this.#online = false;
          flushErrors.push({ clientCommandId: id, code: error.code });
          break;
        }
        if (error instanceof RemoteControlError && error.code === 'rate_limited') {
          flushErrors.push({ clientCommandId: id, code: error.code, retryAfterMs: error.details?.retryAfterMs });
          break;
        }
        if (error instanceof RemoteControlError) {
          this.#outbox.delete(id);
          const previous = this.#commands.get(id) ?? { clientCommandId: id, kind: entry.kind };
          this.#commands.set(id, {
            ...previous,
            localStatus: 'failed',
            status: 'rejected',
            executed: false,
            errorCode: error.code,
            updatedAt: this.#nowIso(),
          });
          flushErrors.push({ clientCommandId: id, code: error.code });
          continue;
        }
        throw error;
      }
    }

    return {
      ...response,
      appliedSnapshot: applied === 1,
      lastAckSeq: this.#lastAckSeq,
      viewStale: this.#viewStale,
      snapshotSequence: this.#snapshotSequence,
      snapshotRevision: this.#snapshotRevision,
      flushed,
      flushErrors,
      commandEvents,
      commands: this.viewCommands(),
    };
  }

  #applyEvent(event, commandEvents) {
    if (!event || event.type !== 'command.settled' || !isRecord(event.payload)) return;
    const payload = event.payload;
    if (payload.deviceId !== this.#deviceId) return;
    const record = this.#commands.get(payload.clientCommandId);
    if (!record || record.localStatus !== 'submitted') return;
    if (payload.outcome === COMMAND_STATUS.EXECUTED) {
      if (payload.receipt === null || payload.receipt === undefined) return; // never execute without a receipt
      record.status = COMMAND_STATUS.EXECUTED;
      record.executed = true;
      record.receipt = clone(payload.receipt);
    } else {
      record.status = payload.outcome;
      record.executed = false;
      record.receipt = payload.receipt ?? null;
    }
    record.updatedAt = this.#nowIso();
    commandEvents.push({ seq: event.seq, clientCommandId: payload.clientCommandId, outcome: payload.outcome });
  }

  /** Pull authoritative host command views while connected. Never marks executed without a receipt. */
  refreshCommands() {
    if (!this.#connectionId) fail('client_not_attached', 'Attach a credential before refreshing commands.');
    if (!this.#online) return this.viewCommands();
    for (const record of this.#commands.values()) {
      if (record.localStatus !== 'submitted' || record.status !== COMMAND_STATUS.PENDING) continue;
      try {
        const view = this.#service.getCommandView({ connectionId: this.#connectionId, clientCommandId: record.clientCommandId });
        if (!view.found) continue;
        record.status = view.status;
        record.executed = view.executed === true && view.receipt !== null && view.receipt !== undefined;
        record.receipt = clone(view.receipt ?? null);
        record.emergency = clone(view.emergency ?? null);
        record.updatedAt = this.#nowIso();
      } catch (error) {
        if (error instanceof RemoteControlError && error.code === 'connection_not_found') { this.#online = false; break; }
        throw error;
      }
    }
    return this.viewCommands();
  }
}

// ---------------------------------------------------------------------------
// D3 Travel Mode readiness evaluation (pure, snapshot-based)
// ---------------------------------------------------------------------------

export const TRAVEL_READINESS_FORMAT = 'shall-remote-travel-readiness';
export const TRAVEL_READINESS_VERSION = 1;

export const TRAVEL_READINESS_STATUS = Object.freeze({
  READY: 'Ready',
  NEEDS_ATTENTION: 'Needs attention',
  UNTESTED: 'Untested',
});

export const TRAVEL_READINESS_CHECKS = Object.freeze([
  Object.freeze({ key: 'power', title: 'Host power' }),
  Object.freeze({ key: 'sleep', title: 'Sleep policy' }),
  Object.freeze({ key: 'connectivity', title: 'Connectivity and off-LAN access' }),
  Object.freeze({ key: 'runtime', title: 'Host runtime health' }),
  Object.freeze({ key: 'pairedDevices', title: 'Paired devices' }),
  Object.freeze({ key: 'keepAwake', title: 'Time-limited keep-awake' }),
]);

export const TRAVEL_READINESS_CHECK_KEYS = Object.freeze(TRAVEL_READINESS_CHECKS.map((check) => check.key));

export const TRAVEL_READINESS_DEFAULTS = Object.freeze({
  maxObservationAgeMs: 5 * 60 * 1000,
  maxExternalTestAgeMs: 24 * 60 * 60 * 1000,
  maxPairedDeviceAgeMs: 24 * 60 * 60 * 1000,
  maxKeepAwakeMs: 240 * 60 * 1000,
  futureSkewMs: 2 * 60 * 1000,
});

export const TRAVEL_READINESS_LIMITATIONS = Object.freeze([
  Object.freeze({
    key: 'sleeping-or-powered-off-host',
    title: 'Sleeping, powered-off or quit host',
    detail: 'A sleeping, powered-off or fully quit host cannot be reached. Remote wake is not supported; keep-awake is a request that can still be overridden by manual sleep, a closed lid, thermal protection, battery policy or restart.',
  }),
  Object.freeze({
    key: 'offline-emergency-stop',
    title: 'Offline emergency stop is not guaranteed',
    detail: 'An emergency stop sent while the host is offline, asleep or powered off is not delivered and is not queued by this core. Never rely on a mobile emergency stop as the only safety control; act on the host directly.',
  }),
  Object.freeze({
    key: 'keep-awake-time-limited',
    title: 'Keep-awake is time-limited',
    detail: 'Keep-awake is only permitted for an explicit, time-limited window during an approved run. It ends automatically and never extends itself; re-enable it explicitly if you need more time.',
  }),
  Object.freeze({
    key: 'network-dependency',
    title: 'Private network dependency',
    detail: 'Away-from-home access depends on a reachable private network (for example Tailscale or self-managed WireGuard) and an authenticated, encrypted transport. LAN-only access is not off-LAN evidence, and the runtime is never exposed unauthenticated to the public internet.',
  }),
  Object.freeze({
    key: 'closed-lid',
    title: 'Closed lid can sleep the host',
    detail: 'Most laptops sleep when the lid closes even with keep-awake active. Keep the lid open unless this host is explicitly configured and tested otherwise.',
  }),
  Object.freeze({
    key: 'revoked-devices',
    title: 'Paired devices can be revoked',
    detail: 'A paired device whose credential is revoked or expired cannot control the host; pair and confirm a device with view and emergency_stop scope before travelling.',
  }),
  Object.freeze({
    key: 'os-overrides',
    title: 'The OS can still interrupt',
    detail: 'The operating system can still sleep, restart or power off the host regardless of this report. Re-check Travel Mode readiness after any restart.',
  }),
]);

export const TRAVEL_READINESS_POLICY = Object.freeze({
  desktopHostIsExecutionAuthority: true,
  remoteWakeSupported: false,
  offlineEmergencyStopGuaranteed: false,
  requireCurrentEvidence: true,
  failClosed: true,
  keepAwakeRequiresExplicitOptIn: true,
  keepAwakeNeverAutoExtends: true,
  loopbackOrLanTestsNeverProveOffLanAccess: true,
});

function travelEmptyReport(nowMs) {
  return {
    format: TRAVEL_READINESS_FORMAT,
    version: TRAVEL_READINESS_VERSION,
    generatedAt: iso(nowMs),
    overall: null,
    checklist: [],
    keepAwake: null,
    guarantees: null,
    limitations: [],
    authority: null,
    policy: null,
  };
}

function travelCheck(key, title, outcome) {
  return {
    key,
    title,
    status: outcome.status,
    code: outcome.code,
    summary: outcome.summary,
    remediation: outcome.remediation ?? null,
    observedAt: outcome.observedAt ?? null,
    evidence: outcome.evidence ?? {},
  };
}

const travelReady = (code, summary, observedAt, evidence = {}) => ({
  status: TRAVEL_READINESS_STATUS.READY, code, summary, remediation: null, observedAt, evidence,
});
const travelUntested = (code, summary, remediation, observedAt = null, evidence = {}) => ({
  status: TRAVEL_READINESS_STATUS.UNTESTED, code, summary, remediation, observedAt, evidence,
});
const travelAttention = (code, summary, remediation, observedAt = null, evidence = {}) => ({
  status: TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, code, summary, remediation, observedAt, evidence,
});

function travelObservation(section, nowMs, maxAgeMs, futureSkewMs, label) {
  const observedAt = section?.observedAt ?? section?.capturedAt ?? section?.checkedAt ?? section?.at;
  const ms = toMs(observedAt);
  if (!Number.isFinite(ms)) {
    return { ok: false, outcome: travelUntested('missing-observation', `${label} has no observation time and cannot be trusted.`, `Provide a current ${label.toLowerCase()} observation.`) };
  }
  if (ms - nowMs > futureSkewMs) {
    return { ok: false, outcome: travelUntested('future-observation', `${label} is dated in the future; it is not current evidence.`, 'Re-record the observation and check the host clock.', iso(ms)) };
  }
  if (nowMs - ms > maxAgeMs) {
    return { ok: false, outcome: travelUntested('stale-observation', `${label} is older than ${Math.round(maxAgeMs / 60000)} minutes and is not current evidence.`, 'Re-run the readiness observation.', iso(ms)) };
  }
  return { ok: true, ms, iso: iso(ms) };
}

function evalTravelPower(snapshot, ctx) {
  const section = snapshot.power;
  if (!isRecord(section)) return travelUntested('missing', 'Host power has not been observed.', 'Connect the host to AC power and record a fresh power observation.');
  const obs = travelObservation(section, ctx.nowMs, ctx.thresholds.maxObservationAgeMs, ctx.thresholds.futureSkewMs, 'Host power observation');
  if (!obs.ok) return obs.outcome;
  if (section.onAc === true) {
    return travelReady('on-ac', 'Host is on AC power.', obs.iso, { onAc: true, batteryPercent: typeof section.batteryPercent === 'number' ? section.batteryPercent : null });
  }
  if (section.onAc === false) {
    return travelAttention('not-on-ac', 'Host is running on battery; an unattended host may sleep or power off.', 'Connect AC power before travelling and re-check readiness.', obs.iso, { onAc: false });
  }
  return travelUntested('unknown', 'Host AC status is unknown.', 'Record whether the host is on AC power.', obs.iso, {});
}

function evalTravelSleep(snapshot, ctx) {
  const section = snapshot.sleep;
  if (!isRecord(section)) return travelUntested('missing', 'Sleep policy has not been observed.', 'Record the host sleep policy and whether idle sleep is prevented.');
  const obs = travelObservation(section, ctx.nowMs, ctx.thresholds.maxObservationAgeMs, ctx.thresholds.futureSkewMs, 'Sleep policy observation');
  if (!obs.ok) return obs.outcome;
  if (section.idleSleepPrevented === false) {
    return travelAttention('sleep-allowed', 'Idle sleep is allowed; the host may become unreachable while you are away.', 'Enable a time-limited keep-awake for the approved run and re-check.', obs.iso, { idleSleepPrevented: false });
  }
  if (section.idleSleepPrevented !== true) {
    return travelUntested('unknown', 'The idle-sleep policy is unknown.', 'Record whether idle sleep is prevented.', obs.iso, {});
  }
  if (section.lidClosed === true && section.lidCloseSleeps !== false) {
    return travelAttention('closed-lid-sleep', 'The lid is closed and this host sleeps on lid close.', 'Keep the lid open or use a host explicitly configured and tested to stay awake with the lid closed.', obs.iso, { idleSleepPrevented: true, lidClosed: true });
  }
  return travelReady('sleep-prevented', 'Idle sleep is currently prevented. Manual sleep, a closed lid, thermal protection or restart can still stop the host.', obs.iso, { idleSleepPrevented: true, lidClosed: section.lidClosed === true, lidCloseSleeps: section.lidCloseSleeps === true });
}

function looksLocalHostname(value) {
  const raw = String(value ?? '').trim();
  let host = raw.toLowerCase().replace(/^\[|\]$/g, '').split('/')[0];
  try {
    host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch { /* keep the simple split above */ }
  if (!host) return false;
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'host.docker.internal'
    || host === '::1' || host === '0.0.0.0' || /^127\./.test(host)
    || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

function evalTravelConnectivity(snapshot, ctx) {
  const section = snapshot.connectivity;
  if (!isRecord(section)) return travelUntested('missing', 'Connectivity has not been observed.', 'Record the remote-access network mode and run the external connectivity test.');
  const obs = travelObservation(section, ctx.nowMs, ctx.thresholds.maxObservationAgeMs, ctx.thresholds.futureSkewMs, 'Connectivity observation');
  if (!obs.ok) return obs.outcome;
  if (section.publicExposure === true) {
    return travelAttention('public-exposure', 'The runtime is exposed to the public internet; this is never acceptable.', 'Remove public exposure and use a private authenticated network (for example Tailscale or WireGuard).', obs.iso, { publicExposure: true });
  }
  const mode = typeof section.mode === 'string' ? section.mode : null;
  if (mode === 'lan') {
    return travelAttention('lan-only', 'Only LAN access is configured; this does not work away from home.', 'Enable a private off-LAN network (Tailscale or WireGuard) and verify it from another network.', obs.iso, { mode });
  }
  if (mode !== 'tailscale' && mode !== 'wireguard') {
    return travelUntested('unknown-mode', 'The remote-access network mode is missing or unknown.', 'Record the private network mode (tailscale or wireguard).', obs.iso, { mode });
  }
  if (section.active !== true) {
    return travelAttention('private-network-inactive', `The ${mode} private network is not active.`, `Start ${mode} and re-check connectivity.`, obs.iso, { mode, active: false });
  }
  const test = section.externalTest;
  if (!isRecord(test)) {
    return travelUntested('external-test-missing', 'Network mode looks fine, but no off-LAN connectivity test was recorded.', 'Run the connectivity test from a phone on cellular (not the host or LAN) and record the result.', obs.iso, { mode, active: true });
  }
  if (test.result !== 'passed') {
    if (test.result === 'failed') {
      return travelAttention('external-test-failed', 'The last external connectivity test failed.', 'Check the private network and host runtime, then re-run the external test.', typeof test.testedAt === 'string' ? test.testedAt : null, { mode, result: 'failed' });
    }
    return travelUntested('external-test-missing-result', 'The external connectivity test has no passing result.', 'Re-run the external connectivity test from another network.', null, { mode });
  }
  if (test.scope !== 'external') {
    return travelUntested('external-test-not-external', 'The recorded test scope is not "external"; loopback or LAN tests never prove off-LAN access.', 'Run the test from outside the host network (for example cellular) and record scope "external".', typeof test.testedAt === 'string' ? test.testedAt : null, { scope: test.scope ?? null });
  }
  const testMs = toMs(test.testedAt);
  if (!Number.isFinite(testMs)) {
    return travelUntested('external-test-undated', 'The external connectivity test has no valid time.', 'Re-run the external connectivity test and record when it ran.', null, {});
  }
  if (testMs - ctx.nowMs > ctx.thresholds.futureSkewMs) {
    return travelUntested('external-test-future', 'The external connectivity test is dated in the future.', 'Re-run the external connectivity test and check the host clock.', iso(testMs));
  }
  if (ctx.nowMs - testMs > ctx.thresholds.maxExternalTestAgeMs) {
    return travelUntested('external-test-stale', 'The external connectivity test is older than 24 hours and is not current evidence.', 'Re-run the external connectivity test from another network.', iso(testMs));
  }
  if (test.target !== undefined && looksLocalHostname(test.target)) {
    return travelUntested('external-test-local-target', 'The recorded test target is a loopback or LAN address, so it cannot prove off-LAN access.', 'Test against the private HTTPS tunnel URL from another network.', iso(testMs), { target: String(test.target).slice(0, 200) });
  }
  return travelReady('off-lan-verified', `Off-LAN access through ${mode} passed its external connectivity test.`, obs.iso, {
    mode, active: true,
    externalTest: { result: 'passed', scope: 'external', testedAt: iso(testMs), target: test.target ? String(test.target).slice(0, 200) : null },
  });
}

function evalTravelRuntime(snapshot, ctx) {
  const section = snapshot.runtime;
  if (!isRecord(section)) return travelUntested('missing', 'Host runtime health has not been observed.', 'Record a current host runtime health observation.');
  const obs = travelObservation(section, ctx.nowMs, ctx.thresholds.maxObservationAgeMs, ctx.thresholds.futureSkewMs, 'Host runtime observation');
  if (!obs.ok) return obs.outcome;
  if (section.running !== true) {
    return travelAttention('runtime-stopped', 'The desktop host runtime is not running.', 'Open the desktop host and restart its runtime before travelling.', obs.iso, { running: false });
  }
  if (section.healthy !== true) {
    if (section.healthy === false) {
      return travelAttention('runtime-unhealthy', 'The desktop host runtime is running but unhealthy.', 'Resolve the runtime health problem and re-check.', obs.iso, { running: true, healthy: false });
    }
    return travelUntested('health-unknown', 'Host runtime health is unknown.', 'Record whether the runtime is healthy.', obs.iso, { running: true });
  }
  return travelReady('runtime-healthy', 'The desktop host runtime is running and healthy.', obs.iso, { running: true, healthy: true });
}

function evalTravelPairedDevices(snapshot, ctx) {
  const devices = snapshot.pairedDevices;
  if (devices === undefined) return travelUntested('missing', 'Paired devices have not been checked.', 'Pair a device with view and emergency_stop scope, then re-check.');
  if (!Array.isArray(devices)) return travelUntested('invalid', 'pairedDevices must be an array.', 'Record the paired devices from Remote Control settings.');
  if (devices.length === 0) {
    return travelAttention('no-paired-device', 'No paired device is available for remote control.', 'Pair a phone from Desktop → Settings → Remote Control → Pair device.', null, {});
  }
  const eligible = [];
  let latestSeenMs = NaN;
  for (const device of devices) {
    if (!isRecord(device)) continue;
    if (device.state !== 'active') continue;
    if (!Array.isArray(device.scopes)) continue;
    if (!device.scopes.includes(REMOTE_SCOPES.VIEW) || !device.scopes.includes(REMOTE_SCOPES.EMERGENCY_STOP)) continue;
    eligible.push(device);
    const seen = toMs(device.lastSeenAt);
    if (Number.isFinite(seen) && (!Number.isFinite(latestSeenMs) || seen > latestSeenMs)) latestSeenMs = seen;
  }
  if (eligible.length === 0) {
    return travelAttention('device-scope-missing', 'No active paired device has both view and emergency_stop scope.', 'Pair (or re-scope) a device with both view and emergency_stop permissions.', null, { deviceCount: devices.length });
  }
  if (!Number.isFinite(latestSeenMs)) {
    return travelUntested('last-seen-unknown', 'The paired device has no recorded last-seen time.', 'Connect the paired device once so its last-seen time is recorded.', null, { eligibleCount: eligible.length });
  }
  if (latestSeenMs - ctx.nowMs > ctx.thresholds.futureSkewMs) {
    return travelUntested('last-seen-future', 'The paired device last-seen time is in the future.', 'Reconnect the device and re-check the host clock.', iso(latestSeenMs));
  }
  if (ctx.nowMs - latestSeenMs > ctx.thresholds.maxPairedDeviceAgeMs) {
    return travelAttention('device-stale', 'The eligible paired device has not been seen for over 24 hours.', 'Reconnect the device, confirm its scope, and re-check.', iso(latestSeenMs), { eligibleCount: eligible.length });
  }
  return travelReady('device-ready', `${eligible.length} active paired device(s) with view and emergency_stop scope.`, iso(latestSeenMs), { eligibleCount: eligible.length, lastSeenAt: iso(latestSeenMs) });
}

function evalTravelKeepAwake(snapshot, ctx) {
  const section = snapshot.keepAwake;
  if (!isRecord(section)) {
    return travelUntested('missing', 'Keep-awake has not been configured for this travel window.', 'Explicitly enable time-limited keep-awake for the approved run.', null, {});
  }
  if (section.active !== true) {
    return travelAttention('keep-awake-not-active', 'Time-limited keep-awake is not active.', 'Explicitly enable time-limited keep-awake for the approved run.', null, { active: false });
  }
  if (section.explicit !== true) {
    return travelAttention('explicit-opt-in-required', 'Keep-awake was not explicitly requested for this travel window.', 'Enable keep-awake explicitly for the approved run; it is never implicit.', null, { explicit: false });
  }
  if (typeof section.approvedRunId !== 'string' || section.approvedRunId.trim() === '') {
    return travelAttention('approved-run-required', 'Keep-awake is not tied to an approved run.', 'Start an approved run and enable the time-limited keep-awake window for it.', null, {});
  }
  const startedMs = toMs(section.startedAt);
  const expiresMs = toMs(section.expiresAt);
  if (!Number.isFinite(startedMs) || !Number.isFinite(expiresMs)) {
    return travelUntested('invalid-window', 'The keep-awake window has no valid start/expiry.', 'Record the explicit keep-awake startedAt and expiresAt.', null, {});
  }
  if (startedMs - ctx.nowMs > ctx.thresholds.futureSkewMs) {
    return travelUntested('not-started', 'The keep-awake window starts in the future.', 'Wait for the window to start or re-enable it now.', iso(startedMs));
  }
  if (ctx.nowMs >= expiresMs) {
    return travelAttention('keep-awake-expired', 'The time-limited keep-awake window has expired. It is not extended automatically.', 'Explicitly enable a new time-limited keep-awake window.', iso(expiresMs), { expiresAt: iso(expiresMs) });
  }
  const durationMs = expiresMs - startedMs;
  if (durationMs <= 0) {
    return travelUntested('invalid-window', 'The keep-awake window expires before it starts.', 'Re-enable keep-awake with a valid startedAt/expiresAt.', null, {});
  }
  if (durationMs > ctx.thresholds.maxKeepAwakeMs) {
    return travelAttention('keep-awake-too-long', 'The keep-awake window is longer than the permitted time limit.', `Limit keep-awake to at most ${Math.round(ctx.thresholds.maxKeepAwakeMs / 60000)} minutes.`, iso(expiresMs), { durationMs, maxDurationMs: ctx.thresholds.maxKeepAwakeMs });
  }
  return travelReady('keep-awake-window', `Keep-awake is active for an explicit window ending at ${iso(expiresMs)}. It ends automatically and never extends itself.`, iso(startedMs), {
    expiresAt: iso(expiresMs), remainingMs: Math.max(0, expiresMs - ctx.nowMs), durationMs, approvedRunId: section.approvedRunId,
  });
}

const TRAVEL_EVALUATORS = Object.freeze({
  power: evalTravelPower,
  sleep: evalTravelSleep,
  connectivity: evalTravelConnectivity,
  runtime: evalTravelRuntime,
  pairedDevices: evalTravelPairedDevices,
  keepAwake: evalTravelKeepAwake,
});

function travelResolveThresholds(options) {
  const thresholds = { ...TRAVEL_READINESS_DEFAULTS };
  if (options.thresholds === undefined) return thresholds;
  if (!isRecord(options.thresholds)) fail('travel_invalid_input', 'thresholds must be a plain object.');
  for (const [key, value] of Object.entries(options.thresholds)) {
    if (!(key in TRAVEL_READINESS_DEFAULTS)) fail('travel_invalid_input', `unknown readiness threshold: ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail('travel_invalid_input', `thresholds.${key} must be a non-negative number.`);
    thresholds[key] = value;
  }
  return thresholds;
}

/**
 * Evaluate D3 Travel Mode readiness from an observed host snapshot. Pure and
 * deterministic given `options.now`. Missing, stale, future-dated or
 * loopback-only evidence is never Ready. No remote-wake or offline-stop
 * delivery is ever promised.
 */
export function evaluateTravelReadiness(snapshot = {}, options = {}) {
  if (!isRecord(snapshot)) fail('travel_invalid_input', 'snapshot must be a plain object.');
  if (!isRecord(options)) fail('travel_invalid_input', 'options must be a plain object.');
  let nowMs;
  if (options.now === undefined) nowMs = Date.now();
  else nowMs = toMs(options.now);
  if (!Number.isFinite(nowMs)) fail('travel_invalid_input', 'now must be a Date, epoch milliseconds or ISO timestamp.');
  const thresholds = travelResolveThresholds(options);
  const ctx = { nowMs, thresholds };

  const checklist = TRAVEL_READINESS_CHECKS.map(({ key, title }) => {
    const outcome = TRAVEL_EVALUATORS[key](snapshot, ctx);
    return travelCheck(key, title, outcome);
  });

  const counts = { ready: 0, needsAttention: 0, untested: 0, total: checklist.length };
  const blockers = [];
  const untestedChecks = [];
  for (const item of checklist) {
    if (item.status === TRAVEL_READINESS_STATUS.READY) counts.ready += 1;
    else if (item.status === TRAVEL_READINESS_STATUS.NEEDS_ATTENTION) { counts.needsAttention += 1; blockers.push(item.key); }
    else { counts.untested += 1; untestedChecks.push(item.key); }
  }
  const overallStatus = counts.needsAttention > 0
    ? TRAVEL_READINESS_STATUS.NEEDS_ATTENTION
    : counts.untested > 0 ? TRAVEL_READINESS_STATUS.UNTESTED : TRAVEL_READINESS_STATUS.READY;
  const summary = overallStatus === TRAVEL_READINESS_STATUS.READY
    ? `All ${checklist.length} Travel Mode readiness checks are Ready. This still cannot promise remote wake or offline emergency-stop delivery.`
    : overallStatus === TRAVEL_READINESS_STATUS.NEEDS_ATTENTION
      ? `${counts.needsAttention} of ${checklist.length} checks need attention before travel: ${blockers.join(', ')}${counts.untested > 0 ? `; ${counts.untested} more are untested` : ''}.`
      : `${counts.untested} of ${checklist.length} checks are untested; Travel Mode is not Ready until current evidence exists for every check.`;

  // Summary of the keep-awake window, when it is structurally valid.
  let keepAwake = null;
  const ka = snapshot.keepAwake;
  if (isRecord(ka)) {
    const started = toMs(ka.startedAt);
    const expires = toMs(ka.expiresAt);
    const validWindow = Number.isFinite(started) && Number.isFinite(expires) && expires > started;
    keepAwake = {
      active: ka.active === true && validWindow && nowMs < expires,
      explicit: ka.explicit === true,
      approvedRunId: typeof ka.approvedRunId === 'string' ? ka.approvedRunId : null,
      startedAt: Number.isFinite(started) ? iso(started) : null,
      expiresAt: Number.isFinite(expires) ? iso(expires) : null,
      remainingMs: validWindow ? Math.max(0, expires - nowMs) : null,
      maxDurationMs: thresholds.maxKeepAwakeMs,
      autoExtend: false,
      expiresAutomatically: true,
      statement: 'Time-limited keep-awake only; it ends at expiresAt and is never extended automatically. Explicit re-enablement is required.',
    };
  }

  const report = {
    format: TRAVEL_READINESS_FORMAT,
    version: TRAVEL_READINESS_VERSION,
    generatedAt: iso(nowMs),
    overall: { status: overallStatus, ready: overallStatus === TRAVEL_READINESS_STATUS.READY, counts, blockers, untestedChecks, summary },
    checklist,
    keepAwake,
    guarantees: {
      remoteWakeSupported: false,
      offlineEmergencyStopGuaranteed: false,
      sleepingHostMayBeUnavailable: true,
      deliveryRequiresReachableAwakeHost: true,
      statement: EMERGENCY_STOP_HONESTY.statement,
    },
    limitations: TRAVEL_READINESS_LIMITATIONS.map((item) => ({ key: item.key, title: item.title, detail: item.detail })),
    authority: {
      execution: 'desktop-host',
      note: 'The desktop host remains the single execution authority. Remote controllers request work; they never execute it.',
    },
    policy: { ...TRAVEL_READINESS_POLICY },
  };
  return report;
}

export function serializeTravelReadinessReport(report) {
  assertTravelReadinessReport(report);
  return JSON.stringify(report);
}

export function assertTravelReadinessReport(report) {
  const bad = (detail) => fail('travel_invalid_report', `not a valid Travel Mode readiness report: ${detail}`);
  if (!isRecord(report)) bad('report must be an object');
  if (report.format !== TRAVEL_READINESS_FORMAT || report.version !== TRAVEL_READINESS_VERSION) bad('unexpected format/version');
  if (typeof report.generatedAt !== 'string' || !Number.isFinite(Date.parse(report.generatedAt))) bad('generatedAt must be a timestamp');
  if (!Array.isArray(report.checklist) || report.checklist.length !== TRAVEL_READINESS_CHECK_KEYS.length) bad('checklist must contain every D3 check');
  const counts = { ready: 0, needsAttention: 0, untested: 0 };
  report.checklist.forEach((item, index) => {
    if (!isRecord(item) || item.key !== TRAVEL_READINESS_CHECK_KEYS[index]) bad(`checklist[${index}] key mismatch`);
    if (![TRAVEL_READINESS_STATUS.READY, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, TRAVEL_READINESS_STATUS.UNTESTED].includes(item.status)) bad(`checklist[${index}] has an unknown status`);
    if (item.status === TRAVEL_READINESS_STATUS.READY && item.remediation !== null) bad(`checklist[${index}] is Ready but has remediation`);
    if (item.status !== TRAVEL_READINESS_STATUS.READY && (typeof item.remediation !== 'string' || item.remediation.trim() === '')) bad(`checklist[${index}] is not Ready and needs remediation`);
    if (item.status === TRAVEL_READINESS_STATUS.READY) counts.ready += 1;
    else if (item.status === TRAVEL_READINESS_STATUS.NEEDS_ATTENTION) counts.needsAttention += 1;
    else counts.untested += 1;
  });
  const overall = report.overall;
  if (!isRecord(overall)) bad('overall is missing');
  if (!isRecord(overall.counts) || overall.counts.ready !== counts.ready || overall.counts.needsAttention !== counts.needsAttention
    || overall.counts.untested !== counts.untested || overall.counts.total !== report.checklist.length) bad('overall.counts disagree with the checklist');
  const expected = counts.needsAttention > 0 ? TRAVEL_READINESS_STATUS.NEEDS_ATTENTION
    : counts.untested > 0 ? TRAVEL_READINESS_STATUS.UNTESTED : TRAVEL_READINESS_STATUS.READY;
  if (overall.status !== expected || overall.ready !== (expected === TRAVEL_READINESS_STATUS.READY)) bad('overall.status disagrees with the checklist');
  if (!isRecord(report.guarantees) || report.guarantees.remoteWakeSupported !== false || report.guarantees.offlineEmergencyStopGuaranteed !== false) bad('guarantees must never promise remote wake or offline emergency-stop delivery');
  if (!Array.isArray(report.limitations) || report.limitations.length === 0) bad('limitations are missing');
  if (!isRecord(report.policy) || report.policy.desktopHostIsExecutionAuthority !== true) bad('policy is missing');
  return report;
}

export default RemoteControlService;

// V6.4 O01 — local-only offline work + durable outbox for reconnect delivery.
//
// This module is a self-contained, DB-backed outbox for owner actions that must
// survive offline periods, expired sessions and interrupted uploads. It does NOT
// execute anything itself and it adds no scheduler/queue: the host injects an
// `executor` whose methods perform the real remote/local action.
//
// Core guarantees (all enforced in SQLite + this state machine):
//   1. One durable row per client-generated `commandId` (1..160 chars, mirroring
//      the existing prompt-queue `commandId` / `Idempotency-Key` contract). The
//      same commandId + same fingerprint is an idempotent replay; the same
//      commandId + a different action is rejected (never silently overwritten).
//   2. Explicit states: pending → inflight → acked | failed | conflict, with
//      bounded invalid transitions. Every transition is appended to an events
//      table. `acked` is final. `failed` / `conflict` block their scope until
//      the user retries, accepts the remote result, or discards them.
//   3. Ordering per (scopeType, scopeId) with scopeType in project | conversation:
//      an entry is only dispatchable when every earlier entry in its scope is
//      settled. Later entries therefore never overtake an earlier retry wait,
//      conflict, failure or incomplete attachment.
//   4. Retry is bounded (maxAttempts) with deterministic exponential backoff
//      (baseDelayMs * factor^(attempts-1), capped by maxDelayMs; an executor's
//      retryAfterMs may extend, never shorten, the wait and is capped too).
//      `attempts` counts execute() calls plus failed upload calls; successful
//      upload progress and read-only status queries are free, auth pauses roll
//      the bump back, and a user retry starts a fresh budget.
//   5. Ambiguous outcomes reconcile through `executor.queryStatus(entry)` BEFORE
//      any re-execution. This covers a lease that outlives its claim, an
//      execute() that threw (the request may have reached the receiver), an
//      explicit `pending` result and a malformed response. The entry is marked
//      needsReconcile=1 and the same commandId is always reused, so a receiver
//      that dedupes by commandId sees at most one effect. A missing queryStatus
//      is never treated as "safe to re-execute": the entry parks (bounded
//      backoff) until the host supplies one. An explicit `status:'retry'`
//      response is a known non-effect and may re-execute directly.
//   6. Attachments: registered with size + sha256 and tracked independently
//      (pending/uploading/complete). The action cannot execute until every
//      attachment is complete; partial upload progress is durable and resumed
//      from the last acknowledged offset via optional executor.uploadAttachment
//      (or via external recordAttachmentProgress/completeAttachment calls).
//   7. Session/authorization pause: 401 → `session_expired`, revocation →
//      `revoked`, other 403 → `auth_required`. The gate is persisted, dispatch
//      stops, and NO entry is dropped or altered other than staying pending.
//      Resuming an auth-kind pause requires `resume({ authVerified: true })`
//      (the host's explicit proof that access was re-established).
//   8. Privacy/no secrets: payloads are canonical-JSON validated, bounded
//      (64 KiB), and rejected when a key is credential-shaped or a value is a
//      high-confidence credential (JWT, Bearer, provider token, private key,
//      credential URL query). Executor error messages/stack are never stored —
//      only a bounded error code. Conflict messages are redacted. Listing views
//      omit payload text unless `includePayload: true` is requested.
//   9. Storage pressure: the additive `enqueueWithDiskPressureRetry()` seam
//      retries SQLITE_FULL/full-disk enqueue failures on a bounded, fixed
//      backoff schedule (default [1000, 2000] ms) and then raises a terminal
//      `outbox/storage-full` error with exhausted/escalated facts. The failed
//      transaction rolls back (no partial row; earlier rows untouched), and a
//      later call with the same commandId is the normal idempotent enqueue.
//      Retries only happen when the service owns the transaction boundary.
//
// Runtime schema: additive tables prefixed `shall_offline_outbox*`, created
// idempotently on construction because this workstream's file scope forbids
// touching migrations. No existing table is read or written.
//
// Scope of the guarantee (honest limits): the outbox never duplicates its own
// durable entry and always resends the same commandId, but "exactly once"
// remote effect still requires the receiver to enforce commandId idempotency
// (the existing prompt queue does this per project + prompt text). Lease
// expiry is how a crashed/interrupted sender is detected; a stale sender whose
// lease was stolen drops its late result and the next dispatch reconciles by
// status query. Delivery is at-least-once with sticky commandId + status-first
// reconciliation, not a distributed transaction.

import { createHash, randomUUID } from 'node:crypto';

export class OutboxError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'OutboxError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details = {}) => {
  throw new OutboxError(code, message, details);
};

export const OUTBOX_STATES = Object.freeze(['pending', 'inflight', 'acked', 'failed', 'conflict']);
export const OUTBOX_SCOPE_TYPES = Object.freeze(['project', 'conversation']);
export const OUTBOX_RESOLUTION_ACTIONS = Object.freeze(['retry', 'discard', 'accept_remote']);
export const OUTBOX_RESOLUTIONS = Object.freeze(['discarded', 'accepted_remote']);
export const OUTBOX_PAUSE_REASONS = Object.freeze(['session_expired', 'revoked', 'auth_required', 'offline', 'manual']);
export const OUTBOX_AUTH_PAUSE_REASONS = Object.freeze(['session_expired', 'revoked', 'auth_required']);
export const OUTBOX_ATTACHMENT_STATES = Object.freeze(['pending', 'uploading', 'complete']);
export const OUTBOX_MAX_COMMAND_ID_LENGTH = 160;
export const OUTBOX_MAX_PAYLOAD_BYTES = 64 * 1024;
export const OUTBOX_MAX_ATTACHMENTS = 32;
export const OUTBOX_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 * 1024;
export const OUTBOX_DEFAULT_MAX_ATTEMPTS = 5;
export const OUTBOX_MAX_ATTEMPTS_LIMIT = 20;
export const OUTBOX_RETRY_DEFAULTS = Object.freeze({ baseDelayMs: 1000, factor: 2, maxDelayMs: 60_000 });
export const OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS = Object.freeze({ delaysMs: Object.freeze([1000, 2000]) });
export const OUTBOX_DEFAULT_LEASE_MS = 30_000;
export const OUTBOX_MAX_RESULT_BYTES = 16 * 1024;
export const OUTBOX_MAX_UPLOAD_STEPS = 64;
export const OUTBOX_MAX_LIST_LIMIT = 500;

/** Allowed state transitions. Anything else throws `outbox/invalid-transition`. */
export const OUTBOX_TRANSITIONS = Object.freeze({
  pending: Object.freeze(['pending', 'inflight', 'acked', 'failed', 'conflict']),
  inflight: Object.freeze(['pending', 'acked', 'failed', 'conflict']),
  acked: Object.freeze([]),
  failed: Object.freeze(['pending', 'failed']),
  conflict: Object.freeze(['pending', 'acked', 'failed']),
});

export const OUTBOX_TABLES = Object.freeze([
  'shall_offline_outbox',
  'shall_offline_outbox_attachments',
  'shall_offline_outbox_events',
  'shall_offline_outbox_state',
]);

export const OUTBOX_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shall_offline_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('project','conversation')),
  scope_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','inflight','acked','failed','conflict')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 20),
  next_attempt_at TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  needs_reconcile INTEGER NOT NULL DEFAULT 0 CHECK (needs_reconcile IN (0,1)),
  last_error_code TEXT,
  result_json TEXT,
  conflict_json TEXT,
  resolution TEXT CHECK (resolution IS NULL OR resolution IN ('discarded','accepted_remote')),
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  acked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_shall_offline_outbox_scope
  ON shall_offline_outbox (scope_type, scope_id, seq);
CREATE INDEX IF NOT EXISTS idx_shall_offline_outbox_state
  ON shall_offline_outbox (state, next_attempt_at);

CREATE TABLE IF NOT EXISTS shall_offline_outbox_attachments (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0 CHECK (uploaded_bytes >= 0),
  state TEXT NOT NULL CHECK (state IN ('pending','uploading','complete')),
  last_error_code TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (command_id, attachment_id)
);
CREATE INDEX IF NOT EXISTS idx_shall_offline_outbox_attachments_cmd
  ON shall_offline_outbox_attachments (command_id, seq);

CREATE TABLE IF NOT EXISTS shall_offline_outbox_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT,
  from_state TEXT,
  to_state TEXT,
  outcome TEXT NOT NULL,
  error_code TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shall_offline_outbox_events_cmd
  ON shall_offline_outbox_events (command_id, seq);

CREATE TABLE IF NOT EXISTS shall_offline_outbox_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests and host integration)
// ---------------------------------------------------------------------------

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';

/** True when a payload key is credential-shaped and must never enter the outbox. */
export function looksLikeSecretKey(key) {
  if (typeof key !== 'string') return false;
  const compact = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/(password|passwd|passphrase|secret|apikey|privatekey|credential|sessiontoken|accesstoken|refreshtoken|idtoken|authtoken|bearertoken|authorization|cookie)/.test(compact)) return true;
  if (compact === 'token' || compact.endsWith('token')) return true;
  return false;
}

// High-confidence credential shapes only; these are rejected in payload values
// and redacted out of conflict messages. No generic entropy heuristic is used.
const SECRET_VALUE_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /[?&](?:access_token|token|api_key|apikey|secret|signature|sig|auth)=[A-Za-z0-9._~+/=-]{8,}/i,
]);

function secretValuePattern(value) {
  for (const pattern of SECRET_VALUE_PATTERNS) if (pattern.test(value)) return true;
  return false;
}

/**
 * Canonical JSON (sorted object keys, no whitespace) used for fingerprints,
 * digests and persisted payloads. Rejects non-JSON values, prototype-polluting
 * keys and credential-shaped content. Deterministic across key insertion order.
 */
export function canonicalOutboxJson(value, path = '$', depth = 0) {
  if (depth > 24) fail('outbox/invalid-payload', `payload is nested too deeply at ${path}`);
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') {
    if (secretValuePattern(value)) fail('outbox/secret-rejected', `payload contains a credential-like value at ${path}; remove it before queueing`, { path });
    return JSON.stringify(value);
  }
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('outbox/invalid-payload', `payload contains a non-finite number at ${path}`, { path });
    return JSON.stringify(value);
  }
  if (type !== 'object') fail('outbox/invalid-payload', `payload contains a non-JSON value (${type}) at ${path}`, { path });
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => canonicalOutboxJson(item, `${path}[${index}]`, depth + 1)).join(',')}]`;
  }
  if (!isPlainObject(value)) fail('outbox/invalid-payload', `payload contains a non-plain object at ${path}`, { path });
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      fail('outbox/invalid-payload', `payload contains a forbidden key at ${path}`, { path });
    }
    if (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key)) {
      fail('outbox/invalid-payload', `payload contains an invalid key at ${path}`, { path });
    }
    if (looksLikeSecretKey(key)) {
      fail('outbox/secret-rejected', `payload field ${path}.${key} looks like a credential field; secrets must never enter the outbox`, { path: `${path}.${key}` });
    }
    parts.push(`${JSON.stringify(key)}:${canonicalOutboxJson(value[key], `${path}.${key}`, depth + 1)}`);
  }
  return `{${parts.join(',')}}`;
}

/** Redact credential-shaped text (for user-visible conflict messages). */
export function redactOutboxText(value, max = 320) {
  let text = typeof value === 'string' ? value : '';
  text = text.replace(/-----BEGIN[\s\S]*?(?:-----END[^\n-]*-----|$)/g, '[redacted-key]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted-token]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]');
  text = text.replace(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g, '[redacted-token]');
  text = text.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[redacted-token]');
  text = text.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted-token]');
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted-token]');
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-token]');
  text = text.replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[redacted-token]');
  text = text.replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted-token]');
  text = text.replace(/([?&](?:access_token|token|api_key|apikey|secret|signature|sig|auth)=)[^&\s]+/gi, '$1[redacted]');
  text = text.replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@');
  if (text.length > max) text = `${text.slice(0, Math.max(0, max - 1))}…`;
  return text;
}

/** Deterministic exponential backoff for the attempt number that just failed. */
export function outboxBackoffDelay(attemptNumber, policy = OUTBOX_RETRY_DEFAULTS) {
  const base = Number.isFinite(policy?.baseDelayMs) ? Math.max(1, policy.baseDelayMs) : OUTBOX_RETRY_DEFAULTS.baseDelayMs;
  const factor = Number.isFinite(policy?.factor) ? Math.max(1, policy.factor) : OUTBOX_RETRY_DEFAULTS.factor;
  const max = Number.isFinite(policy?.maxDelayMs) ? Math.max(base, policy.maxDelayMs) : OUTBOX_RETRY_DEFAULTS.maxDelayMs;
  const exponent = Math.max(0, Math.min(30, Math.trunc(Number(attemptNumber) || 1) - 1));
  return Math.max(1, Math.min(max, Math.round(base * Math.pow(factor, exponent))));
}

export function assertOutboxTransition(from, to) {
  if (!OUTBOX_STATES.includes(from) || !OUTBOX_STATES.includes(to) || !OUTBOX_TRANSITIONS[from].includes(to)) {
    fail('outbox/invalid-transition', `outbox state transition ${String(from)} -> ${String(to)} is not allowed`, { from, to });
  }
}

const CODE_TOKEN = /^[A-Za-z0-9_.:/-]{1,80}$/;

function normaliseErrorCode(value, fallback = 'transport_error') {
  if (typeof value === 'number' && Number.isFinite(value)) value = `http_${value}`;
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  return CODE_TOKEN.test(text) ? text : fallback;
}

/**
 * Pure classification of an executor/upload error into what the outbox should
 * do next. Never inspects or returns `error.message` (it may carry secrets).
 * 401/session codes → pause (session_expired); revoked/suspended → pause
 * (revoked); other 403 → pause (auth_required); 409 → conflict; 4xx → failed;
 * 429/5xx/transport/unknown → retry (code + optional retryAfterMs).
 */
export function classifyOutboxError(error) {
  const rawStatus = error && typeof error === 'object' ? (error.status ?? error.statusCode) : undefined;
  const statusNum = rawStatus === undefined || rawStatus === null ? NaN : Number(rawStatus);
  const status = Number.isInteger(statusNum) ? statusNum : null;
  const name = error && typeof error.name === 'string' ? error.name : '';
  const rawCode = error && typeof error === 'object' ? (error.code ?? error.errorCode) : undefined;
  const code = rawCode === undefined || rawCode === null
    ? normaliseErrorCode(status ?? undefined, 'transport_error')
    : normaliseErrorCode(rawCode, 'transport_error');
  const hay = `${code} ${name}`.toLowerCase();
  const retryRaw = error && typeof error === 'object' ? Number(error.retryAfterMs ?? error.retryAfter ?? NaN) : NaN;
  const retryAfterMs = Number.isFinite(retryRaw) && retryRaw > 0 ? Math.round(retryRaw) : undefined;

  if (status === 401 || /session.?expired|unauthenticated|not.?authenticated|auth.?expired|token.?expired|invalid.?session/.test(hay)) {
    return { action: 'pause', reason: 'session_expired', code };
  }
  if (/revoked|suspended|disabled.?account|account.?disabled/.test(hay)) return { action: 'pause', reason: 'revoked', code };
  if (status === 403 || /forbidden|permission.?denied|unauthori[sz]ed/.test(hay)) return { action: 'pause', reason: 'auth_required', code };
  if (status === 409 || /conflict/.test(hay)) return { action: 'conflict', code, retryAfterMs };
  if (status === 429 || /rate.?limit|too.?many.?requests/.test(hay)) return { action: 'retry', code, retryAfterMs };
  if (status !== null && status >= 500) return { action: 'retry', code, retryAfterMs };
  if (status !== null && status >= 400) return { action: 'failed', code };
  if (/invalid|not.?found|unsupported|too.?large|validation|schema/.test(hay) && !/timeout|network|fetch|connection|socket|offline/.test(hay)) {
    return { action: 'failed', code };
  }
  return { action: 'retry', code, retryAfterMs };
}

/** True for a SQLite storage-full error (errcode 13 / SQLITE_FULL message). */
export function isOutboxStorageFullError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.errcode === 13) return true;
  return /SQLITE_FULL|database or disk is full/i.test(String(error.message ?? ''));
}

// ---------------------------------------------------------------------------
// Internal validation
// ---------------------------------------------------------------------------

function requireToken(value, field, { max = 120, allowWhitespace = false } = {}) {
  if (typeof value !== 'string') fail('outbox/invalid-input', `${field} must be a non-empty string`, { field });
  const text = value;
  if (!text.trim() || text.length > max) fail('outbox/invalid-input', `${field} must be 1-${max} characters`, { field });
  if (/[\u0000-\u001f\u007f]/.test(text)) fail('outbox/invalid-input', `${field} must not contain control characters`, { field });
  if (!allowWhitespace && /\s/.test(text)) fail('outbox/invalid-input', `${field} must not contain whitespace`, { field });
  return text;
}

function normaliseCommandId(value) {
  if (typeof value !== 'string') fail('outbox/invalid-command-id', 'commandId must be a non-empty string of at most 160 characters');
  if (!value.trim() || value.length > OUTBOX_MAX_COMMAND_ID_LENGTH) fail('outbox/invalid-command-id', 'commandId must be a non-empty string of at most 160 characters');
  if (/[\u0000-\u001f\u007f]/.test(value)) fail('outbox/invalid-command-id', 'commandId must not contain control characters');
  return value;
}

function normaliseKind(value) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_.:/-]{0,79}$/.test(value)) {
    fail('outbox/invalid-input', 'kind must be a 1-80 character token such as prompt.create');
  }
  return value;
}

function normaliseAttachments(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('outbox/invalid-attachments', 'attachments must be an array');
  if (value.length > OUTBOX_MAX_ATTACHMENTS) fail('outbox/invalid-attachments', `attachments is limited to ${OUTBOX_MAX_ATTACHMENTS} entries`);
  const seen = new Set();
  return value.map((raw, index) => {
    if (!isPlainObject(raw)) fail('outbox/invalid-attachments', `attachments[${index}] must be an object`, { index });
    const attachmentId = requireToken(raw.attachmentId, `attachments[${index}].attachmentId`, { max: 160 });
    if (seen.has(attachmentId)) fail('outbox/invalid-attachments', `duplicate attachmentId ${JSON.stringify(attachmentId)}`, { index });
    seen.add(attachmentId);
    if (!Number.isInteger(raw.sizeBytes) || raw.sizeBytes <= 0 || raw.sizeBytes > OUTBOX_MAX_ATTACHMENT_BYTES) {
      fail('outbox/invalid-attachments', `attachments[${index}].sizeBytes must be a positive integer`, { index });
    }
    if (typeof raw.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(raw.sha256)) {
      fail('outbox/invalid-attachments', `attachments[${index}].sha256 must be a 64-character hex digest`, { index });
    }
    return { attachmentId, sizeBytes: raw.sizeBytes, sha256: raw.sha256.toLowerCase() };
  });
}

function normaliseRetryPolicy(input, fallbackMaxAttempts) {
  const merged = { ...OUTBOX_RETRY_DEFAULTS, ...(isPlainObject(input) ? input : {}) };
  if (!Number.isInteger(merged.baseDelayMs) || merged.baseDelayMs < 1 || merged.baseDelayMs > 3_600_000) fail('outbox/invalid-retry-policy', 'retry.baseDelayMs must be an integer between 1 and 3600000');
  if (!(typeof merged.factor === 'number' && merged.factor >= 1 && merged.factor <= 10)) fail('outbox/invalid-retry-policy', 'retry.factor must be between 1 and 10');
  if (!Number.isInteger(merged.maxDelayMs) || merged.maxDelayMs < merged.baseDelayMs || merged.maxDelayMs > 86_400_000) fail('outbox/invalid-retry-policy', 'retry.maxDelayMs must be an integer >= baseDelayMs and <= 86400000');
  if (merged.maxAttempts === undefined) merged.maxAttempts = fallbackMaxAttempts ?? OUTBOX_DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(merged.maxAttempts) || merged.maxAttempts < 1 || merged.maxAttempts > OUTBOX_MAX_ATTEMPTS_LIMIT) fail('outbox/invalid-retry-policy', `maxAttempts must be an integer between 1 and ${OUTBOX_MAX_ATTEMPTS_LIMIT}`);
  return { baseDelayMs: merged.baseDelayMs, factor: merged.factor, maxDelayMs: merged.maxDelayMs, maxAttempts: merged.maxAttempts };
}

function isoTime(value, field = 'now') {
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  else ms = NaN;
  if (!Number.isFinite(ms)) fail('outbox/invalid-time', `${field} must be a valid Date, epoch milliseconds or ISO timestamp`);
  return new Date(ms).toISOString();
}

const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

function normaliseConflict(raw, fallbackCode = 'remote_conflict') {
  const source = isPlainObject(raw) ? raw : {};
  const code = typeof source.code === 'string' && CODE_TOKEN.test(source.code.trim()) ? source.code.trim() : fallbackCode;
  const rawMessage = typeof source.message === 'string' ? source.message : '';
  const message = rawMessage.trim()
    ? redactOutboxText(rawMessage.trim(), 320)
    : 'The server reported a conflict for this action. Retry, accept the server result, or discard it.';
  return { code, message, resolutionOptions: [...OUTBOX_RESOLUTION_ACTIONS] };
}

function parseJson(text) {
  if (text === null || text === undefined) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * Durable offline outbox.
 *
 * `new OfflineOutboxService(db, { now?, executor?, retry?, leaseMs?, diskPressureRetry? })`
 *   db        SQLite handle (node:sqlite DatabaseSync or @shall/shall-store openStore)
 *   now       injectable clock `() => Date | epochMs | ISO string` (default: current time)
 *   executor  optional default executor (see `dispatchNext`)
 *   retry     `{ maxAttempts?, baseDelayMs?, factor?, maxDelayMs? }` defaults for new entries
 *   leaseMs   how long an inflight claim is owned before `recoverInflight` may reclaim it
 *   diskPressureRetry `{ delaysMs? }` bounded backoff for `enqueueWithDiskPressureRetry`
 *             (default [1000, 2000] ms; non-decreasing positive integers)
 *
 * Executor contract (all methods optional except `execute`):
 *   execute(entry, ctx)            -> Promise<{ status, result?, error?, conflict?, reason?, retryAfterMs? }>
 *   queryStatus(entry, ctx)        -> Promise<{ status: 'acked'|'pending'|'not_found'|'failed'|'conflict', ... }>
 *   uploadAttachment(att, entry, ctx) -> Promise<{ uploadedBytes, complete?, checksum?, retryAfterMs? }>
 * where status is one of 'acked' | 'pending' | 'retry' | 'failed' | 'conflict' | 'paused'.
 * `entry` carries the parsed payload + attachment descriptors and NEVER any
 * lease token. `ctx` is `{ attempt, now }`. Executors should enforce a request
 * timeout shorter than leaseMs. Methods may be async or return plain values.
 */
export class OfflineOutboxService {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('outbox/invalid-store', 'OfflineOutboxService requires a SQLite store handle');
    }
    if (options === null || typeof options !== 'object' || Array.isArray(options)) fail('outbox/invalid-options', 'options must be an object');
    if (options.now !== undefined && typeof options.now !== 'function') fail('outbox/invalid-clock', 'now must be a function');
    if (options.executor !== undefined && options.executor !== null && typeof options.executor !== 'object') fail('outbox/invalid-executor', 'executor must be an object');
    this.db = db;
    this._clock = typeof options.now === 'function' ? options.now : () => new Date();
    this.executor = options.executor ?? null;
    this.retry = normaliseRetryPolicy(options.retry, OUTBOX_DEFAULT_MAX_ATTEMPTS);
    const leaseMs = options.leaseMs === undefined ? OUTBOX_DEFAULT_LEASE_MS : options.leaseMs;
    if (!Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 3_600_000) fail('outbox/invalid-options', 'leaseMs must be an integer between 1 and 3600000');
    this.leaseMs = leaseMs;
    const diskPressure = options.diskPressureRetry ?? {};
    if (diskPressure === null || typeof diskPressure !== 'object' || Array.isArray(diskPressure)) {
      fail('outbox/invalid-options', 'diskPressureRetry must be an object');
    }
    const diskDelays = diskPressure.delaysMs === undefined
      ? [...OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS.delaysMs]
      : diskPressure.delaysMs;
    if (!Array.isArray(diskDelays) || diskDelays.length > 10
      || !diskDelays.every((value, index) => Number.isInteger(value) && value >= 1 && value <= 3_600_000
        && (index === 0 || value >= diskDelays[index - 1]))) {
      fail('outbox/invalid-options', 'diskPressureRetry.delaysMs must be 0-10 non-decreasing positive integers between 1 and 3600000');
    }
    this.diskPressureRetry = { delaysMs: Object.freeze([...diskDelays]) };
    db.exec(OUTBOX_SCHEMA_SQL);
  }

  // ----- time / rows / events ---------------------------------------------------------

  #time(value) {
    return isoTime(value === undefined ? this._clock() : value);
  }

  #tx(work) {
    if (this.db.isTransaction === true) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  #row(commandId) {
    return this.db.prepare('SELECT * FROM shall_offline_outbox WHERE command_id = ?').get(commandId) ?? null;
  }

  #rowBySeq(seq) {
    return this.db.prepare('SELECT * FROM shall_offline_outbox WHERE seq = ?').get(seq) ?? null;
  }

  #requireRow(commandId) {
    const id = normaliseCommandId(commandId);
    const row = this.#row(id);
    if (!row) fail('outbox/not-found', `no outbox entry for commandId ${JSON.stringify(id)}`, { commandId: id });
    return row;
  }

  #attachmentRows(commandId) {
    return this.db.prepare('SELECT * FROM shall_offline_outbox_attachments WHERE command_id = ? ORDER BY seq ASC').all(commandId);
  }

  #attachmentRow(commandId, attachmentId) {
    return this.db.prepare('SELECT * FROM shall_offline_outbox_attachments WHERE command_id = ? AND attachment_id = ?').get(commandId, attachmentId) ?? null;
  }

  #incompleteAttachments(commandId) {
    return this.db.prepare("SELECT * FROM shall_offline_outbox_attachments WHERE command_id = ? AND state <> 'complete' ORDER BY seq ASC").all(commandId);
  }

  #attachmentView(row) {
    return {
      attachmentId: row.attachment_id,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      uploadedBytes: row.uploaded_bytes,
      state: row.state,
      lastErrorCode: row.last_error_code ?? null,
      updatedAt: row.updated_at,
    };
  }

  #event(commandId, fromState, toState, outcome, errorCode, at) {
    this.db.prepare('INSERT INTO shall_offline_outbox_events (command_id, from_state, to_state, outcome, error_code, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(commandId ?? null, fromState ?? null, toState ?? null, outcome, errorCode ?? null, at);
  }

  #entryView(row, { includePayload = false } = {}) {
    const attachments = this.#attachmentRows(row.command_id).map((a) => this.#attachmentView(a));
    const view = {
      commandId: row.command_id,
      kind: row.kind,
      scopeType: row.scope_type,
      scopeId: row.scope_id,
      state: row.state,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      nextAttemptAt: row.next_attempt_at ?? null,
      needsReconcile: Boolean(row.needs_reconcile),
      lastErrorCode: row.last_error_code ?? null,
      resolution: row.resolution ?? null,
      resolvedAt: row.resolved_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ackedAt: row.acked_at ?? null,
      payloadDigest: row.payload_sha256,
      fingerprint: row.fingerprint,
      attachments,
      result: parseJson(row.result_json),
      conflict: parseJson(row.conflict_json),
      hasPayload: true,
    };
    if (includePayload) view.payload = JSON.parse(row.payload_json);
    return view;
  }

  /** The action handed to the executor: parsed payload + attachments, never the lease token. */
  #actionView(row) {
    return {
      commandId: row.command_id,
      kind: row.kind,
      scopeType: row.scope_type,
      scopeId: row.scope_id,
      payload: JSON.parse(row.payload_json),
      attachments: this.#attachmentRows(row.command_id).map((a) => ({
        attachmentId: a.attachment_id,
        sizeBytes: a.size_bytes,
        sha256: a.sha256,
        uploadedBytes: a.uploaded_bytes,
        state: a.state,
      })),
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
    };
  }

  #transition(row, toState, { outcome, errorCode = null, at, columns = {}, where = null, extraParams = [] }) {
    assertOutboxTransition(row.state, toState);
    const names = Object.keys(columns);
    for (const name of names) {
      if (!/^[a-z_]+$/.test(name)) fail('outbox/internal-error', `invalid transition column ${name}`);
    }
    const sets = ['state = ?', ...names.map((name) => `${name} = ?`), 'updated_at = ?'];
    const params = [toState, ...names.map((name) => columns[name]), at, row.seq, row.state];
    const predicate = where ?? 'seq = ? AND state = ?';
    return this.#tx(() => {
      const result = this.db.prepare(`UPDATE shall_offline_outbox SET ${sets.join(', ')} WHERE ${predicate}`).run(...params, ...extraParams);
      if (Number(result.changes) !== 1) return false;
      this.#event(row.command_id, row.state, toState, outcome, errorCode, at);
      return true;
    });
  }

  // ----- enqueue / read ---------------------------------------------------------------

  /**
   * Durably queue one action. `commandId` is the client-generated idempotency
   * key. Re-enqueueing the same commandId with the same action returns the
   * existing row (`duplicate: true`) in whatever state it is now.
   */
  enqueue(input = {}) {
    if (!isPlainObject(input)) fail('outbox/invalid-input', 'enqueue expects an object');
    const commandId = normaliseCommandId(input.commandId);
    const kind = normaliseKind(input.kind);
    const scopeType = input.scopeType;
    if (!OUTBOX_SCOPE_TYPES.includes(scopeType)) fail('outbox/invalid-scope', `scopeType must be one of ${OUTBOX_SCOPE_TYPES.join(', ')}`);
    const scopeId = requireToken(input.scopeId, 'scopeId', { max: 200, allowWhitespace: true });
    if (!isPlainObject(input.payload)) fail('outbox/invalid-payload', 'payload must be a JSON object');
    const at = this.#time(input.now);
    const payloadJson = canonicalOutboxJson(input.payload);
    if (Buffer.byteLength(payloadJson, 'utf8') > OUTBOX_MAX_PAYLOAD_BYTES) {
      fail('outbox/payload-too-large', `payload exceeds ${OUTBOX_MAX_PAYLOAD_BYTES} bytes`);
    }
    const payloadSha256 = sha256Hex(payloadJson);
    const attachments = normaliseAttachments(input.attachments);
    const maxAttempts = input.maxAttempts === undefined ? this.retry.maxAttempts : input.maxAttempts;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > OUTBOX_MAX_ATTEMPTS_LIMIT) {
      fail('outbox/invalid-input', `maxAttempts must be an integer between 1 and ${OUTBOX_MAX_ATTEMPTS_LIMIT}`, { field: 'maxAttempts' });
    }
    const attachmentFingerprint = [...attachments].sort((a, b) => (a.attachmentId < b.attachmentId ? -1 : a.attachmentId > b.attachmentId ? 1 : 0));
    const fingerprint = sha256Hex(canonicalOutboxJson({ kind, scopeType, scopeId, payload: input.payload, attachments: attachmentFingerprint }));

    const existing = this.#row(commandId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        fail('outbox/command-id-conflict', 'commandId was already used for a different outbox action', { commandId });
      }
      return { entry: this.#entryView(existing, { includePayload: Boolean(input.includePayload) }), duplicate: true };
    }

    this.#tx(() => {
      this.db.prepare(`INSERT INTO shall_offline_outbox
          (command_id, kind, scope_type, scope_id, fingerprint, payload_json, payload_sha256, state, attempts, max_attempts,
           next_attempt_at, needs_reconcile, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,'pending',0,?,?,0,?,?)`)
        .run(commandId, kind, scopeType, scopeId, fingerprint, payloadJson, payloadSha256, maxAttempts, at, at, at);
      for (const attachment of attachments) {
        this.db.prepare(`INSERT INTO shall_offline_outbox_attachments
            (command_id, attachment_id, size_bytes, sha256, uploaded_bytes, state, updated_at)
            VALUES (?,?,?,?,0,'pending',?)`)
          .run(commandId, attachment.attachmentId, attachment.sizeBytes, attachment.sha256, at);
      }
      this.#event(commandId, null, 'pending', 'enqueued', null, at);
    });
    return { entry: this.#entryView(this.#row(commandId), { includePayload: Boolean(input.includePayload) }), duplicate: false };
  }

  /**
   * Enqueue with bounded automatic retry when SQLite reports storage full
   * (`SQLITE_FULL`, errcode 13). Each failed transaction rolls back (SQLite +
   * the service's #tx), so no partial row exists; a successful attempt after
   * retries is the ordinary idempotent enqueue and a later same-commandId
   * replay returns `duplicate: true` without another write.
   *
   * The default schedule is [1000, 2000] ms: after the 3rd failed attempt the
   * budget is exhausted and a terminal `outbox/storage-full` OutboxError is
   * raised with details `{ exhausted: true, escalated: true, terminal: true,
   * attempts, retries, maxRetries, delaysMs, maxDelayMs, errcode: 13 }`.
   * A successful call returns the enqueue result plus `diskPressureRetry:
   * { retries, delaysMs }`. `sleep` may be injected for deterministic tests.
   * Inside a caller-owned transaction the error propagates untouched (the
   * transaction owner must decide); non-storage errors propagate immediately.
   */
  async enqueueWithDiskPressureRetry(input = {}, options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      fail('outbox/invalid-options', 'enqueueWithDiskPressureRetry options must be an object');
    }
    if (options.sleep !== undefined && typeof options.sleep !== 'function') {
      fail('outbox/invalid-options', 'sleep must be a function');
    }
    if (this.db.isTransaction === true) return this.enqueue(input);
    const sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    const delaysMs = this.diskPressureRetry.delaysMs;
    const applied = [];
    for (;;) {
      try {
        return { ...this.enqueue(input), diskPressureRetry: { retries: applied.length, delaysMs: [...applied] } };
      } catch (error) {
        if (!isOutboxStorageFullError(error)) throw error;
        if (applied.length >= delaysMs.length) {
          throw new OutboxError('outbox/storage-full',
            'outbox enqueue failed: storage is full after a bounded retry schedule', {
              exhausted: true,
              escalated: true,
              terminal: true,
              code: 'SQLITE_FULL',
              errcode: 13,
              errorCode: error.code ?? 'ERR_SQLITE_ERROR',
              attempts: applied.length + 1,
              retries: applied.length,
              maxRetries: delaysMs.length,
              delaysMs: [...applied],
              maxDelayMs: delaysMs.length ? Math.max(...applied) : 0,
            });
        }
        const delayMs = delaysMs[applied.length];
        await sleep(delayMs);
        applied.push(delayMs);
      }
    }
  }

  /** Entry view by commandId, or null. Payload text is included only when requested. */
  get(commandId, { includePayload = false } = {}) {
    const row = this.#row(normaliseCommandId(commandId));
    return row ? this.#entryView(row, { includePayload }) : null;
  }

  /** Creation-order listing (order:'desc' is newest-first), filterable by state and scope. */
  list({ state, scopeType, scopeId, limit = 100, offset = 0, order = 'asc', includePayload = false } = {}) {
    if (state !== undefined && !OUTBOX_STATES.includes(state)) fail('outbox/invalid-input', `state must be one of ${OUTBOX_STATES.join(', ')}`);
    if (scopeType !== undefined && !OUTBOX_SCOPE_TYPES.includes(scopeType)) fail('outbox/invalid-input', `scopeType must be one of ${OUTBOX_SCOPE_TYPES.join(', ')}`);
    if (scopeId !== undefined) requireToken(scopeId, 'scopeId', { max: 200, allowWhitespace: true });
    if (!Number.isInteger(limit) || limit < 1 || limit > OUTBOX_MAX_LIST_LIMIT) fail('outbox/invalid-input', `limit must be an integer between 1 and ${OUTBOX_MAX_LIST_LIMIT}`);
    if (!Number.isInteger(offset) || offset < 0) fail('outbox/invalid-input', 'offset must be a non-negative integer');
    if (order !== 'asc' && order !== 'desc') fail('outbox/invalid-input', "order must be 'asc' or 'desc'");
    const clauses = [];
    const params = [];
    if (state !== undefined) { clauses.push('state = ?'); params.push(state); }
    if (scopeType !== undefined) { clauses.push('scope_type = ?'); params.push(scopeType); }
    if (scopeId !== undefined) { clauses.push('scope_id = ?'); params.push(scopeId); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM shall_offline_outbox ${where} ORDER BY seq ${order === 'desc' ? 'DESC' : 'ASC'} LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return rows.map((row) => this.#entryView(row, { includePayload }));
  }

  counts() {
    const out = { pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0, total: 0 };
    const rows = this.db.prepare('SELECT state, COUNT(*) AS c FROM shall_offline_outbox GROUP BY state').all();
    for (const row of rows) {
      if (Object.hasOwn(out, row.state)) out[row.state] = Number(row.c);
      out.total += Number(row.c);
    }
    return out;
  }

  /** User-visible conflicts that still need a decision (nothing is auto-discarded). */
  conflicts({ limit = 100 } = {}) {
    return this.list({ state: 'conflict', limit });
  }

  /** Transition audit trail in append order (no payload or message text is stored). */
  events({ commandId, limit = 200 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > OUTBOX_MAX_LIST_LIMIT) fail('outbox/invalid-input', `limit must be an integer between 1 and ${OUTBOX_MAX_LIST_LIMIT}`);
    const rows = commandId === undefined
      ? this.db.prepare('SELECT * FROM shall_offline_outbox_events ORDER BY seq ASC LIMIT ?').all(limit)
      : this.db.prepare('SELECT * FROM shall_offline_outbox_events WHERE command_id = ? ORDER BY seq ASC LIMIT ?').all(normaliseCommandId(commandId), limit);
    return rows.map((row) => ({
      seq: row.seq,
      commandId: row.command_id ?? null,
      fromState: row.from_state ?? null,
      toState: row.to_state ?? null,
      outcome: row.outcome,
      errorCode: row.error_code ?? null,
      at: row.at,
    }));
  }

  // ----- session / authorization gate ------------------------------------------------

  gate() {
    const row = this.db.prepare("SELECT value_json, updated_at FROM shall_offline_outbox_state WHERE key = 'gate'").get();
    if (!row) return { paused: false, reason: null, pausedAt: null, updatedAt: null };
    const parsed = parseJson(row.value_json);
    if (!isPlainObject(parsed)) fail('outbox/corrupt-gate', 'persisted outbox gate state is corrupt');
    return {
      paused: Boolean(parsed.paused),
      reason: parsed.reason ?? null,
      pausedAt: parsed.pausedAt ?? null,
      resumedAt: parsed.resumedAt ?? null,
      updatedAt: row.updated_at,
    };
  }

  #writeGate(gateValue, at) {
    this.db.prepare(`INSERT INTO shall_offline_outbox_state (key, value_json, updated_at) VALUES ('gate', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(JSON.stringify(gateValue), at);
  }

  #pauseGate(reason, at) {
    return this.#tx(() => {
      const current = this.gate();
      if (current.paused) return current; // first pause wins; never silently swapped
      const value = { paused: true, reason, pausedAt: at };
      this.#writeGate(value, at);
      this.#event(null, null, null, 'outbox_paused', reason, at);
      return this.gate();
    });
  }

  /**
   * Pause all dispatch. Entries are untouched (no deletion, no state change,
   * no retry budget burned while paused). `reason` must be one of
   * OUTBOX_PAUSE_REASONS. Calling pause while already paused keeps the first.
   */
  pause(reason, { now } = {}) {
    if (!OUTBOX_PAUSE_REASONS.includes(reason)) fail('outbox/invalid-pause-reason', `pause reason must be one of ${OUTBOX_PAUSE_REASONS.join(', ')}`);
    return this.#pauseGate(reason, this.#time(now));
  }

  /**
   * Resume dispatch. An auth-kind pause (session_expired / revoked /
   * auth_required) is only lifted with `authVerified: true` — the host asserts
   * the session was revalidated (or access restored). Without it this throws
   * and nothing changes. Pending entries whose last error is the pause reason
   * become immediately eligible again; they were never dropped.
   */
  resume({ now, authVerified = false } = {}) {
    const at = this.#time(now);
    const current = this.gate();
    if (!current.paused) return { resumed: false, gate: current };
    if (OUTBOX_AUTH_PAUSE_REASONS.includes(current.reason) && authVerified !== true) {
      fail('outbox/auth-required', `outbox is paused (${current.reason}); revalidate the session and call resume({ authVerified: true })`, { reason: current.reason });
    }
    this.#tx(() => {
      this.#writeGate({ paused: false, reason: null, pausedAt: null, resumedAt: at, lastReason: current.reason }, at);
      this.#event(null, null, null, 'outbox_resumed', current.reason, at);
      this.db.prepare("UPDATE shall_offline_outbox SET next_attempt_at = ?, updated_at = ? WHERE state = 'pending' AND last_error_code = ?")
        .run(at, at, current.reason);
    });
    return { resumed: true, gate: this.gate() };
  }

  // ----- attachments -----------------------------------------------------------------

  #updateAttachment(commandId, attachmentId, { uploadedBytes, state, errorCode = null, at }) {
    this.db.prepare(`UPDATE shall_offline_outbox_attachments SET uploaded_bytes = ?, state = ?, last_error_code = ?, updated_at = ?
      WHERE command_id = ? AND attachment_id = ?`).run(uploadedBytes, state, errorCode, at, commandId, attachmentId);
    return this.#attachmentRow(commandId, attachmentId);
  }

  /**
   * Host-reported upload progress for an attachment of a PENDING entry. Bytes
   * must be monotonically non-decreasing and never exceed sizeBytes; `complete`
   * requires the full byte count (and a matching checksum when provided).
   * Duplicate reports are idempotent. This is for hosts that drive uploads
   * themselves; the optional executor.uploadAttachment hook is the alternative.
   */
  recordAttachmentProgress({ commandId, attachmentId, uploadedBytes, complete = false, checksum = null, now } = {}) {
    const at = this.#time(now);
    const row = this.#requireRow(commandId);
    if (row.state !== 'pending') fail('outbox/entry-not-pending', `attachment progress can only be recorded while the entry is pending (state=${row.state})`, { state: row.state });
    const id = requireToken(attachmentId, 'attachmentId', { max: 160 });
    const attachment = this.#attachmentRow(row.command_id, id);
    if (!attachment) fail('outbox/attachment-not-found', `unknown attachment ${JSON.stringify(id)} for this entry`, { attachmentId: id });
    if (!Number.isInteger(uploadedBytes) || uploadedBytes < 0 || uploadedBytes > attachment.size_bytes) {
      fail('outbox/invalid-upload-progress', `uploadedBytes must be an integer between 0 and ${attachment.size_bytes}`, { attachmentId: id });
    }
    if (attachment.state === 'complete') {
      if (complete && uploadedBytes === attachment.size_bytes) return this.#attachmentView(attachment);
      fail('outbox/attachment-already-complete', 'attachment is already complete; progress cannot be changed', { attachmentId: id });
    }
    if (uploadedBytes < attachment.uploaded_bytes) {
      fail('outbox/attachment-progress-regression', `uploadedBytes cannot move backwards (was ${attachment.uploaded_bytes})`, { attachmentId: id });
    }
    if (complete && uploadedBytes !== attachment.size_bytes) {
      fail('outbox/attachment-incomplete', `attachment is incomplete (${uploadedBytes}/${attachment.size_bytes} bytes)`, { attachmentId: id, uploadedBytes, sizeBytes: attachment.size_bytes });
    }
    if (complete && checksum !== null && checksum !== undefined) {
      if (typeof checksum !== 'string' || !/^[0-9a-fA-F]{64}$/.test(checksum)) fail('outbox/invalid-input', 'checksum must be a 64-character hex sha256');
      if (checksum.toLowerCase() !== attachment.sha256) fail('outbox/attachment-checksum-mismatch', 'attachment checksum does not match the registered digest', { attachmentId: id });
    }
    const state = complete ? 'complete' : (uploadedBytes > 0 ? 'uploading' : 'pending');
    const updated = this.#updateAttachment(row.command_id, id, { uploadedBytes, state, errorCode: null, at });
    if (complete) this.#event(row.command_id, null, null, 'attachment_complete', null, at);
    return this.#attachmentView(updated);
  }

  /** Mark the whole attachment uploaded (requires full size; optional sha256 check). */
  completeAttachment({ commandId, attachmentId, checksum = null, now } = {}) {
    const row = this.#requireRow(commandId);
    const id = requireToken(attachmentId, 'attachmentId', { max: 160 });
    const attachment = this.#attachmentRow(row.command_id, id);
    if (!attachment) fail('outbox/attachment-not-found', `unknown attachment ${JSON.stringify(id)} for this entry`, { attachmentId: id });
    return this.recordAttachmentProgress({ commandId: row.command_id, attachmentId: id, uploadedBytes: attachment.size_bytes, complete: true, checksum, now });
  }

  // ----- recovery / resolution -------------------------------------------------------

  /**
   * Reclaim inflight claims whose lease expired (e.g. the process died mid
   * request). They return to pending with needsReconcile=1 so the next
   * dispatch queries remote status before any re-execution. No attempt is
   * added or removed here and no entry is dropped.
   */
  recoverInflight({ now } = {}) {
    const at = this.#time(now);
    const rows = this.db.prepare("SELECT * FROM shall_offline_outbox WHERE state = 'inflight' AND (lease_expires_at IS NULL OR lease_expires_at <= ?) ORDER BY seq ASC").all(at);
    const commandIds = this.#tx(() => {
      const ids = [];
      for (const row of rows) {
        const result = this.db.prepare(`UPDATE shall_offline_outbox SET state = 'pending', needs_reconcile = 1, lease_token = NULL,
            lease_expires_at = NULL, next_attempt_at = ?, last_error_code = 'lease_expired', updated_at = ?
          WHERE seq = ? AND state = 'inflight'`).run(at, at, row.seq);
        if (Number(result.changes) === 1) {
          this.#event(row.command_id, 'inflight', 'pending', 'lease_expired', 'lease_expired', at);
          ids.push(row.command_id);
        }
      }
      return ids;
    });
    return { recovered: commandIds.length, commandIds };
  }

  /**
   * User decision for a failed/conflicted entry:
   *   retry         → pending, fresh attempt budget, clears conflict/error
   *   discard       → resolution 'discarded' (conflict becomes failed), unblocks scope
   *   accept_remote → (conflict only) acked with resolution 'accepted_remote'
   * Resolved entries are final; pending/inflight/acked entries are not resolvable.
   */
  resolve({ commandId, action, now } = {}) {
    const at = this.#time(now);
    const row = this.#requireRow(commandId);
    if (!OUTBOX_RESOLUTION_ACTIONS.includes(action)) fail('outbox/invalid-resolution', `action must be one of ${OUTBOX_RESOLUTION_ACTIONS.join(', ')}`);
    if (row.resolution) fail('outbox/already-resolved', `entry was already resolved (${row.resolution})`, { resolution: row.resolution });
    this.#tx(() => {
      if (row.state === 'conflict') {
        if (action === 'retry') {
          this.#transition(row, 'pending', {
            outcome: 'user_retry', at,
            columns: { attempts: 0, next_attempt_at: at, needs_reconcile: 0, lease_token: null, lease_expires_at: null, conflict_json: null, last_error_code: null },
          });
        } else if (action === 'accept_remote') {
          this.#transition(row, 'acked', {
            outcome: 'accepted_remote', at,
            columns: { resolution: 'accepted_remote', resolved_at: at, acked_at: at, next_attempt_at: null, lease_token: null, lease_expires_at: null, needs_reconcile: 0 },
          });
        } else {
          this.#transition(row, 'failed', {
            outcome: 'discarded', errorCode: 'discarded', at,
            columns: { resolution: 'discarded', resolved_at: at, next_attempt_at: null, lease_token: null, lease_expires_at: null, needs_reconcile: 0 },
          });
        }
      } else if (row.state === 'failed') {
        if (action === 'retry') {
          this.#transition(row, 'pending', {
            outcome: 'user_retry', at,
            columns: { attempts: 0, next_attempt_at: at, needs_reconcile: 0, lease_token: null, lease_expires_at: null, conflict_json: null, last_error_code: null },
          });
        } else if (action === 'discard') {
          this.#transition(row, 'failed', {
            outcome: 'discarded', errorCode: 'discarded', at,
            columns: { resolution: 'discarded', resolved_at: at, next_attempt_at: null, needs_reconcile: 0 },
          });
        } else {
          fail('outbox/invalid-resolution', "accept_remote is only valid for a conflict");
        }
      } else {
        fail('outbox/not-resolvable', `entry in state ${row.state} has no failure or conflict to resolve`, { state: row.state });
      }
    });
    return this.get(row.command_id);
  }

  // ----- dispatch --------------------------------------------------------------------

  #hasBlockingPredecessor(row) {
    const blocker = this.db.prepare(`SELECT 1 AS blocked FROM shall_offline_outbox
      WHERE scope_type = ? AND scope_id = ? AND seq < ?
        AND NOT (state = 'acked' OR (state IN ('failed','conflict') AND resolution IS NOT NULL))
      LIMIT 1`).get(row.scope_type, row.scope_id, row.seq);
    return Boolean(blocker);
  }

  #claim(row, at) {
    const token = randomUUID();
    const leaseExpiresAt = new Date(Date.parse(at) + this.leaseMs).toISOString();
    const result = this.db.prepare(`UPDATE shall_offline_outbox SET state = 'inflight', lease_token = ?, lease_expires_at = ?, updated_at = ?
      WHERE seq = ? AND state = 'pending' AND needs_reconcile = 0`).run(token, leaseExpiresAt, at, row.seq);
    if (Number(result.changes) !== 1) return null;
    this.#event(row.command_id, 'pending', 'inflight', 'claimed', null, at);
    return { ...row, state: 'inflight', lease_token: token, lease_expires_at: leaseExpiresAt, updated_at: at };
  }

  #finishInflight(row, toState, { outcome, errorCode = null, at, columns = {} }) {
    return this.#transition(row, toState, {
      outcome, errorCode, at,
      columns: { lease_token: null, lease_expires_at: null, ...columns },
      where: 'seq = ? AND state = ? AND lease_token = ?',
      extraParams: [row.lease_token],
    });
  }

  #retryInflight(row, { at, errorCode, retryAfterMs, needsReconcile = 0 }) {
    if (row.attempts >= row.max_attempts) return this.#failInflight(row, { at, errorCode });
    const delay = Math.min(
      this.retry.maxDelayMs,
      Math.max(outboxBackoffDelay(row.attempts, this.retry), Number.isFinite(retryAfterMs) ? Math.max(0, Math.round(retryAfterMs)) : 0),
    );
    const nextAttemptAt = new Date(Date.parse(at) + delay).toISOString();
    const ok = this.#finishInflight(row, 'pending', {
      outcome: 'retry', errorCode, at,
      columns: { next_attempt_at: nextAttemptAt, needs_reconcile: needsReconcile ? 1 : 0, last_error_code: errorCode },
    });
    return ok ? 'retry' : 'lease_lost';
  }

  #failInflight(row, { at, errorCode }) {
    const ok = this.#finishInflight(row, 'failed', {
      outcome: 'failed', errorCode, at,
      columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: errorCode },
    });
    return ok ? 'failed' : 'lease_lost';
  }

  #conflictInflight(row, conflict, { at, errorCode }) {
    const normalised = normaliseConflict(conflict, normaliseErrorCode(errorCode, 'remote_conflict'));
    const ok = this.#finishInflight(row, 'conflict', {
      outcome: 'conflict', errorCode: normalised.code, at,
      columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: normalised.code, conflict_json: JSON.stringify(normalised) },
    });
    return ok ? 'conflict' : 'lease_lost';
  }

  #pauseInflight(row, reason, { at, errorCode }) {
    const pauseReason = OUTBOX_PAUSE_REASONS.includes(reason) ? reason : 'session_expired';
    this.#pauseGate(pauseReason, at);
    // A session refusal is not a delivery attempt: roll back the bump and do
    // not consume the retry budget. The entry stays pending with all data.
    const ok = this.#finishInflight(row, 'pending', {
      outcome: 'paused', errorCode, at,
      columns: {
        attempts: Math.max(0, row.attempts - 1),
        next_attempt_at: at,
        needs_reconcile: 0,
        last_error_code: pauseReason,
      },
    });
    return ok ? 'paused' : 'lease_lost';
  }

  #handleErrorFromInflight(row, error, at, { ambiguous = false } = {}) {
    const classified = classifyOutboxError(error);
    if (classified.action === 'pause') return this.#pauseInflight(row, classified.reason, { at, errorCode: classified.code });
    if (classified.action === 'conflict') {
      const raw = isPlainObject(error?.conflict) ? error.conflict : (isPlainObject(error) && typeof error.message === 'string' ? { message: error.message } : {});
      return this.#conflictInflight(row, { ...raw, code: raw.code ?? classified.code }, { at, errorCode: classified.code });
    }
    if (classified.action === 'failed') return this.#failInflight(row, { at, errorCode: classified.code });
    // A thrown execute() error is an ambiguous outcome (the request may have
    // reached the receiver): the next attempt must query status first. Upload
    // errors are resumable from the acknowledged byte offset, so not ambiguous.
    return this.#retryInflight(row, { at, errorCode: classified.code, retryAfterMs: classified.retryAfterMs, needsReconcile: ambiguous ? 1 : 0 });
  }

  #bumpAttempts(row, at) {
    const result = this.db.prepare("UPDATE shall_offline_outbox SET attempts = attempts + 1, updated_at = ? WHERE seq = ? AND state = 'inflight' AND lease_token = ?")
      .run(at, row.seq, row.lease_token);
    if (Number(result.changes) !== 1) return null;
    return { ...row, attempts: row.attempts + 1, updated_at: at };
  }

  async #invoke(executor, method, ...args) {
    const value = executor[method](...args);
    return isThenable(value) ? await value : value;
  }

  async #handleExecuteResult(row, result, at) {
    if (!isPlainObject(result) || typeof result.status !== 'string') {
      // execute() was invoked but gave no usable outcome: treat it as ambiguous.
      return this.#retryInflight(row, { at, errorCode: 'invalid_executor_response', retryAfterMs: undefined, needsReconcile: 1 });
    }
    const status = result.status;
    if (status === 'acked') {
      const resultJson = this.#safeResultJson(result.result);
      const ok = this.#finishInflight(row, 'acked', {
        outcome: 'acked', at,
        columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: null, result_json: resultJson, acked_at: at },
      });
      return ok ? 'acked' : 'lease_lost';
    }
    if (status === 'pending') {
      const ok = this.#finishInflight(row, 'pending', {
        outcome: 'pending', at,
        columns: { next_attempt_at: at, needs_reconcile: 1, last_error_code: null },
      });
      return ok ? 'pending' : 'lease_lost';
    }
    if (status === 'retry') {
      const code = normaliseErrorCode(result.error?.code ?? result.code, 'remote_retry');
      return this.#retryInflight(row, { at, errorCode: code, retryAfterMs: Number(result.retryAfterMs ?? result.error?.retryAfterMs) });
    }
    if (status === 'failed') {
      const code = normaliseErrorCode(result.error?.code ?? result.code, 'remote_failed');
      return this.#failInflight(row, { at, errorCode: code });
    }
    if (status === 'conflict') {
      const conflict = { ...(isPlainObject(result.conflict) ? result.conflict : {}) };
      return this.#conflictInflight(row, conflict, { at, errorCode: normaliseErrorCode(conflict.code, 'remote_conflict') });
    }
    if (status === 'paused') {
      const reason = OUTBOX_PAUSE_REASONS.includes(result.reason) ? result.reason : 'session_expired';
      return this.#pauseInflight(row, reason, { at, errorCode: normaliseErrorCode(result.error?.code ?? result.code, reason) });
    }
    return this.#retryInflight(row, { at, errorCode: 'invalid_executor_response', retryAfterMs: Number(result.retryAfterMs), needsReconcile: 1 });
  }

  async #executeClaimed(row, executor, at) {
    if (row.attempts >= row.max_attempts) {
      return this.#failInflight(row, { at, errorCode: 'attempts_exhausted' });
    }
    const bumped = this.#bumpAttempts(row, at);
    if (!bumped) return 'lease_lost';
    const entry = this.#actionView(bumped);
    let result;
    try {
      result = await this.#invoke(executor, 'execute', entry, { attempt: bumped.attempts, now: at });
    } catch (error) {
      return this.#handleErrorFromInflight(bumped, error, at, { ambiguous: true });
    }
    return this.#handleExecuteResult(bumped, result, at);
  }

  #safeResultJson(result) {
    if (result === undefined || result === null) return null;
    try {
      const json = canonicalOutboxJson(result, '$.result');
      if (Buffer.byteLength(json, 'utf8') > OUTBOX_MAX_RESULT_BYTES) return JSON.stringify({ omitted: true, reason: 'result_too_large' });
      return json;
    } catch {
      return JSON.stringify({ omitted: true, reason: 'result_not_storable' });
    }
  }

  async #reconcile(row, executor, at) {
    if (typeof executor.queryStatus !== 'function') {
      const delay = outboxBackoffDelay(Math.max(1, row.attempts), this.retry);
      const nextAttemptAt = new Date(Date.parse(at) + delay).toISOString();
      this.db.prepare(`UPDATE shall_offline_outbox SET next_attempt_at = ?, last_error_code = 'status_query_unavailable', updated_at = ?
        WHERE seq = ? AND state = 'pending'`).run(nextAttemptAt, at, row.seq);
      this.#event(row.command_id, 'pending', 'pending', 'reconcile_retry', 'status_query_unavailable', at);
      return { done: true, result: { dispatched: true, outcome: 'reconcile_unavailable' } };
    }
    let response;
    try {
      response = await this.#invoke(executor, 'queryStatus', this.#actionView(row), { attempt: row.attempts, now: at });
    } catch (error) {
      return { done: true, result: this.#reconcileFailure(row, error, at) };
    }
    if (!isPlainObject(response) || typeof response.status !== 'string') {
      return { done: true, result: this.#reconcileFailure(row, { code: 'invalid_status_response' }, at) };
    }
    const status = response.status;
    if (status === 'acked') {
      const resultJson = this.#safeResultJson(response.result);
      this.#transition(row, 'acked', {
        outcome: 'reconciled_acked', at,
        columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: null, result_json: resultJson, acked_at: at },
      });
      return { done: true, result: { dispatched: true, outcome: 'reconciled_acked' } };
    }
    if (status === 'pending') {
      const delay = Math.min(
        this.retry.maxDelayMs,
        Math.max(outboxBackoffDelay(Math.max(1, row.attempts), this.retry), Number.isFinite(Number(response.retryAfterMs)) ? Math.max(0, Math.round(Number(response.retryAfterMs))) : 0),
      );
      const nextAttemptAt = new Date(Date.parse(at) + delay).toISOString();
      this.db.prepare('UPDATE shall_offline_outbox SET next_attempt_at = ?, updated_at = ? WHERE seq = ? AND state = ?')
        .run(nextAttemptAt, at, row.seq, 'pending');
      this.#event(row.command_id, 'pending', 'pending', 'reconcile_pending', null, at);
      return { done: true, result: { dispatched: true, outcome: 'reconcile_pending' } };
    }
    if (status === 'not_found') {
      if (row.attempts >= row.max_attempts) {
        this.#transition(row, 'failed', {
          outcome: 'failed', errorCode: 'attempts_exhausted', at,
          columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: 'attempts_exhausted' },
        });
        return { done: true, result: { dispatched: true, outcome: 'failed' } };
      }
      this.db.prepare('UPDATE shall_offline_outbox SET needs_reconcile = 0, next_attempt_at = ?, updated_at = ? WHERE seq = ? AND state = ?')
        .run(at, at, row.seq, 'pending');
      this.#event(row.command_id, 'pending', 'pending', 'reconcile_not_found', null, at);
      return { done: false };
    }
    if (status === 'conflict') {
      const conflict = isPlainObject(response.conflict) ? response.conflict : {};
      const normalised = normaliseConflict(conflict, normaliseErrorCode(conflict.code, 'remote_conflict'));
      this.#transition(row, 'conflict', {
        outcome: 'conflict', errorCode: normalised.code, at,
        columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: normalised.code, conflict_json: JSON.stringify(normalised) },
      });
      return { done: true, result: { dispatched: true, outcome: 'conflict' } };
    }
    if (status === 'failed') {
      const code = normaliseErrorCode(response.error?.code ?? response.code, 'remote_failed');
      this.#transition(row, 'failed', {
        outcome: 'failed', errorCode: code, at,
        columns: { next_attempt_at: null, needs_reconcile: 0, last_error_code: code },
      });
      return { done: true, result: { dispatched: true, outcome: 'failed' } };
    }
    return { done: true, result: this.#reconcileFailure(row, { code: 'invalid_status_response' }, at) };
  }

  #reconcileFailure(row, error, at) {
    const classified = classifyOutboxError(error);
    if (classified.action === 'pause') {
      this.#pauseGate(classified.reason, at);
      this.db.prepare('UPDATE shall_offline_outbox SET last_error_code = ?, updated_at = ? WHERE seq = ? AND state = ?')
        .run(classified.reason, at, row.seq, 'pending');
      return { dispatched: true, outcome: 'paused' };
    }
    const delay = Math.min(
      this.retry.maxDelayMs,
      Math.max(outboxBackoffDelay(Math.max(1, row.attempts), this.retry), Number.isFinite(classified.retryAfterMs) ? Math.round(classified.retryAfterMs) : 0),
    );
    const nextAttemptAt = new Date(Date.parse(at) + delay).toISOString();
    this.db.prepare('UPDATE shall_offline_outbox SET next_attempt_at = ?, last_error_code = ?, updated_at = ? WHERE seq = ? AND state = ?')
      .run(nextAttemptAt, classified.code, at, row.seq, 'pending');
    this.#event(row.command_id, 'pending', 'pending', 'reconcile_retry', classified.code, at);
    return { dispatched: true, outcome: 'retry' };
  }

  async #driveUploads(leaseRow, executor, at) {
    const token = leaseRow.lease_token;
    for (let step = 0; step < OUTBOX_MAX_UPLOAD_STEPS; step += 1) {
      const row = this.#rowBySeq(leaseRow.seq);
      if (!row || row.state !== 'inflight' || row.lease_token !== token) return { dispatched: false, reason: 'lease_lost' };
      const incomplete = this.#incompleteAttachments(row.command_id);
      if (!incomplete.length) return null; // all complete → proceed to execute
      if (row.attempts >= row.max_attempts) {
        return { dispatched: true, outcome: this.#failInflight(row, { at, errorCode: 'attempts_exhausted' }) };
      }
      const attachment = incomplete[0];
      const attachmentView = {
        attachmentId: attachment.attachment_id,
        sizeBytes: attachment.size_bytes,
        sha256: attachment.sha256,
        uploadedBytes: attachment.uploaded_bytes,
        state: attachment.state,
        commandId: row.command_id,
      };
      // Successful upload progress does not consume the retry budget; an
      // upload call that throws or returns no valid progress does (bounded).
      let result;
      try {
        result = await this.#invoke(executor, 'uploadAttachment', attachmentView, this.#actionView(row), { attempt: row.attempts + 1, now: at });
      } catch (error) {
        const bumped = this.#bumpAttempts(row, at);
        if (!bumped) return { dispatched: false, reason: 'lease_lost' };
        const outcome = this.#handleErrorFromInflight(bumped, error, at);
        return { dispatched: true, outcome };
      }
      const retryUpload = (code, retryAfterMs) => {
        const bumped = this.#bumpAttempts(row, at);
        if (!bumped) return { dispatched: false, reason: 'lease_lost' };
        return { dispatched: true, outcome: this.#retryInflight(bumped, { at, errorCode: code, retryAfterMs }) };
      };
      if (!isPlainObject(result) || !Number.isInteger(result.uploadedBytes)) return retryUpload('invalid_upload_response', Number(result?.retryAfterMs));
      const uploaded = result.uploadedBytes;
      if (uploaded < attachment.uploaded_bytes || uploaded > attachment.size_bytes) return retryUpload('invalid_upload_response');
      const complete = result.complete === true;
      if (complete && uploaded !== attachment.size_bytes) return retryUpload('attachment_incomplete');
      if (result.checksum !== undefined && result.checksum !== null) {
        if (typeof result.checksum !== 'string' || !/^[0-9a-fA-F]{64}$/.test(result.checksum)) return retryUpload('invalid_upload_response');
        if (result.checksum.toLowerCase() !== attachment.sha256) return retryUpload('attachment_checksum_mismatch');
      }
      const state = complete ? 'complete' : (uploaded > 0 ? 'uploading' : 'pending');
      this.#updateAttachment(row.command_id, attachment.attachment_id, { uploadedBytes: uploaded, state, errorCode: null, at });
      if (complete) {
        this.#event(row.command_id, null, null, 'attachment_complete', null, at);
        continue;
      }
      if (uploaded === attachment.uploaded_bytes) {
        // No progress and not complete: do not spin. Back off (bounded) and resume later.
        return retryUpload('upload_pending', Number(result.retryAfterMs));
      }
      // Progress acknowledged: loop to continue uploading from the new offset.
    }
    // Upload-step budget reached: give the lease back, keeping durable progress.
    const row = this.#rowBySeq(leaseRow.seq);
    if (!row || row.state !== 'inflight' || row.lease_token !== token) return { dispatched: false, reason: 'lease_lost' };
    const ok = this.#finishInflight(row, 'pending', {
      outcome: 'uploading', errorCode: null, at,
      columns: { next_attempt_at: at, needs_reconcile: 0 },
    });
    return { dispatched: true, outcome: ok ? 'uploading' : 'lease_lost' };
  }

  async #dispatchCandidate(row, executor, at) {
    let current = row;
    if (current.needs_reconcile) {
      const reconciled = await this.#reconcile(current, executor, at);
      if (reconciled.done) return reconciled.result;
      current = this.#rowBySeq(current.seq);
      if (!current || current.state !== 'pending') return null;
    }
    const incomplete = this.#incompleteAttachments(current.command_id);
    if (incomplete.length > 0 && typeof executor.uploadAttachment !== 'function') {
      return null; // host-driven uploads only: wait for recordAttachmentProgress/completeAttachment
    }
    if (current.attempts >= current.max_attempts) {
      const ok = this.#transition(current, 'failed', {
        outcome: 'attempts_exhausted', errorCode: 'attempts_exhausted', at,
        columns: { next_attempt_at: null, needs_reconcile: 0, lease_token: null, lease_expires_at: null, last_error_code: 'attempts_exhausted' },
      });
      return ok ? { dispatched: true, outcome: 'failed' } : null;
    }
    const claimed = this.#claim(current, at);
    if (!claimed) return null;
    if (incomplete.length > 0) {
      const upload = await this.#driveUploads(claimed, executor, at);
      if (upload) return upload;
    }
    const fresh = this.#rowBySeq(claimed.seq);
    if (!fresh || fresh.state !== 'inflight' || fresh.lease_token !== claimed.lease_token) return { dispatched: false, reason: 'lease_lost' };
    const outcome = await this.#executeClaimed(fresh, executor, at);
    return { dispatched: true, outcome };
  }

  /**
   * Process at most one dispatchable head (per-scope ordering) and return what
   * happened. Claims are leased; outcomes are persisted with a lease-token
   * guard, so a stale in-flight sender cannot overwrite a recovered entry.
   * Returns `{ dispatched: false, reason }` when paused, idle, blocked by an
   * earlier entry/incomplete attachments, or when no executor is supplied.
   */
  async dispatchNext({ now, executor } = {}) {
    const at = this.#time(now);
    const gate = this.gate();
    if (gate.paused) return { dispatched: false, reason: 'paused', pauseReason: gate.reason };
    const exec = executor ?? this.executor;
    if (!exec || typeof exec !== 'object' || typeof exec.execute !== 'function') return { dispatched: false, reason: 'executor_missing' };
    this.recoverInflight({ now: at });
    const candidates = this.db.prepare("SELECT seq FROM shall_offline_outbox WHERE state = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ? ORDER BY seq ASC").all(at);
    let blocked = false;
    for (const candidate of candidates) {
      const row = this.#rowBySeq(candidate.seq);
      if (!row || row.state !== 'pending') continue;
      if (this.#hasBlockingPredecessor(row)) { blocked = true; continue; }
      const result = await this.#dispatchCandidate(row, exec, at);
      if (result) {
        return { ...result, commandId: row.command_id, entry: this.get(row.command_id) };
      }
      blocked = true;
    }
    return { dispatched: false, reason: blocked ? 'blocked' : 'idle' };
  }

  /**
   * Drain every immediately dispatchable entry at one fixed timestamp. A
   * retry scheduled into the future stops its scope (ordering) while other
   * scopes may continue. `now` is NOT advanced between iterations, so callers
   * control time explicitly (deterministic simulation, no timers).
   */
  async flush({ now, executor, limit = 500 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) fail('outbox/invalid-input', 'limit must be an integer between 1 and 5000');
    const at = this.#time(now);
    const results = [];
    for (let index = 0; index < limit; index += 1) {
      const result = await this.dispatchNext({ now: at, executor });
      if (!result.dispatched) {
        return { processed: results.length, results, stopped: result.reason, pauseReason: result.pauseReason, counts: this.counts() };
      }
      results.push(result);
      if (result.outcome === 'paused') {
        return { processed: results.length, results, stopped: 'paused', pauseReason: this.gate().reason, counts: this.counts() };
      }
    }
    return { processed: results.length, results, stopped: 'limit', counts: this.counts() };
  }
}

export default OfflineOutboxService;

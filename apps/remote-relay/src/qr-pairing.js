// V6.2 — safe QR mobile pairing bootstrap (isolated, opt-in module).
//
// The existing relay flow (apps/remote-relay/src/server.js `POST
// /api/v1/remote/pair`) consumes a one-time code and immediately enrols the
// browser device + session. This module adds an *approval-gated* bootstrap
// that can be wired beside it without touching the running relay, starting a
// second runtime, scheduler or queue, or adding a schema migration.
//
// Flow (all state lives in the shared SQLite store, never in process memory):
//
//   host:   DeviceService.createPairingToken(...)  → 6–8 char code (15 min TTL)
//   host:   buildPairingUrl() / createPairingPayload() / renderPairingQr()
//   phone:  POST /api/v1/remote/pair/claim     { code, name }
//             → consumes the code atomically, creates an `approvals` row
//               (kind=remote_device_pairing) + pending request, returns a
//               high-entropy pollToken (only its hash is used to derive ids)
//   owner:  approves/rejects that approvals row from the existing approvals
//           inbox (ApprovalService.decide) or QrPairingService.decide()
//   phone:  POST /api/v1/remote/pair/status    { requestId, pollToken } → state
//   phone:  POST /api/v1/remote/pair/complete  { requestId, pollToken }
//             → only after approval: creates the device + remote session and
//               sets the HttpOnly session cookie. Never before.
//
// No code path here inspects or mutates a scheduler/work queue; the relay
// keeps proxying to the single authoritative runtime.

import { createHash, randomBytes } from 'node:crypto';
import {
  REMOTE_PERMISSION_PROFILES,
  REMOTE_SESSION_COOKIE,
  createRemoteSession,
} from '@shall/shall-remote';
import { renderQrSvg } from './qr-code.js';

export const QR_PAIRING_KIND = 'remote_device_pairing';
export const QR_PAIRING_SCOPE = 'remote_pairing';
export const QR_PAIRING_REQUEST_TTL_MS = 5 * 60 * 1000;
export const QR_PAIRING_MAX_REQUEST_TTL_MS = 15 * 60 * 1000;
export const QR_PAIRING_MIN_REQUEST_TTL_MS = 1000;
// Same bound as QR_MAX_BYTES (QR version 10-M): a pairing URL that passes this
// check is guaranteed to fit in the dependency-free QR encoder. URL.pathname
// is ASCII after URL normalisation, so characters == UTF-8 bytes here.
export const QR_PAIRING_MAX_URL_LENGTH = 213;
const MAX_BODY_BYTES = 4096;
const MAX_NAME_LENGTH = 80;

// DeviceService.createPairingToken() emits 6–8 chars: base64url of 6 bytes with
// '-' / '_' stripped, uppercased. Match that contract exactly so existing and
// newly minted codes are accepted alike.
const PAIRING_CODE_PATTERN = /^[A-Z0-9]{6,8}$/;
const POLL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const REQUEST_ID_PATTERN = /^pr_qpr_[0-9a-f]{24}$/;

/** Error type whose `status`/`message` are safe to send to an unauthenticated caller. */
export class PairingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'PairingError';
    this.status = status;
    this.code = code;
  }
}

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

/** Uppercase + validate the host-issued pairing code (6–8 alphanumeric chars). */
export function normalizePairingCode(raw) {
  if (typeof raw !== 'string') throw new PairingError(400, 'INVALID_CODE', 'pairing code is required');
  const code = raw.trim().toUpperCase();
  if (!PAIRING_CODE_PATTERN.test(code)) throw new PairingError(400, 'INVALID_CODE', 'pairing code must be 6 to 8 letters or digits');
  return code;
}

/** Strip control/bidi characters and clamp a display label (device name etc.). */
export function sanitizeDeviceLabel(raw, maxLength = MAX_NAME_LENGTH) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Private-network host guard for cleartext (http) relay URLs. The relay itself
 * refuses public binds (assertPrivateBind); this stops the host UI from putting
 * a pairing code into a QR URL that would traverse the public internet over
 * plain http. Hostnames it cannot classify need https.
 */
export function isPrivateRelayHost(hostname) {
  let host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  for (const suffix of ['.local', '.ts.net', '.internal', '.lan', '.home.arpa']) {
    if (host.endsWith(suffix)) return true;
  }
  if (!host.includes('.') && !host.includes(':')) return true; // single-label LAN name
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd')) return true; // ULA (fc00::/7)
  if (/^fe[89ab]/.test(host)) return true; // IPv6 link-local
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true; // Tailscale CGNAT
  return false;
}

function normalizeRelayBase(relayUrl) {
  if (typeof relayUrl !== 'string' || !relayUrl.trim()) {
    throw new PairingError(400, 'INVALID_RELAY_URL', 'relay URL is required');
  }
  let url;
  try {
    url = new URL(relayUrl.trim());
  } catch {
    throw new PairingError(400, 'INVALID_RELAY_URL', 'relay URL must be an absolute http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PairingError(400, 'INVALID_RELAY_URL', 'relay URL must use http or https');
  }
  if (url.username || url.password) {
    throw new PairingError(400, 'INVALID_RELAY_URL', 'relay URL must not contain credentials');
  }
  if (url.search || url.hash) {
    throw new PairingError(400, 'INVALID_RELAY_URL', 'relay URL must not contain a query string or fragment');
  }
  if (url.protocol === 'http:' && !isPrivateRelayHost(url.hostname)) {
    throw new PairingError(400, 'INSECURE_RELAY_URL', 'http relay URLs are restricted to private-network hosts; use https otherwise');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/pair')) pathname = pathname.slice(0, -'/pair'.length).replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

/**
 * Build the scannable `/pair?code=…` URL. The code is the only secret in it;
 * callers must not add query parameters, fragments or credentials.
 */
export function buildPairingUrl({ relayUrl, code } = {}) {
  const normalizedCode = normalizePairingCode(code);
  const base = normalizeRelayBase(relayUrl);
  const url = `${base}/pair?code=${encodeURIComponent(normalizedCode)}`;
  if (url.length > QR_PAIRING_MAX_URL_LENGTH) {
    throw new PairingError(400, 'RELAY_URL_TOO_LONG', `pairing URL must stay under ${QR_PAIRING_MAX_URL_LENGTH} characters`);
  }
  return url;
}

/**
 * Data model handed to the UI. `url` is exactly what the QR encodes; the rest
 * is metadata for captions, expiry display and manual-code fallback.
 */
export function createPairingPayload({ relayUrl, code, expiresAt = null } = {}) {
  const url = buildPairingUrl({ relayUrl, code });
  const normalizedCode = normalizePairingCode(code);
  const base = normalizeRelayBase(relayUrl);
  let expiresIso = null;
  if (expiresAt !== null && expiresAt !== undefined) {
    const date = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
    if (Number.isNaN(date.getTime())) throw new PairingError(400, 'INVALID_EXPIRY', 'expiresAt must be a valid date');
    expiresIso = date.toISOString();
  }
  return { v: 1, type: 'shall-remote-pairing', url, relayBase: base, code: normalizedCode, expiresAt: expiresIso };
}

/** Payload + deterministic SVG for the host screen (no external QR library). */
export function renderPairingQr({ relayUrl, code, expiresAt = null, ...svgOptions } = {}) {
  const payload = createPairingPayload({ relayUrl, code, expiresAt });
  const svg = renderQrSvg(payload.url, svgOptions);
  return { payload, svg };
}

/** Cookie string for the browser session issued by `complete`. */
export function buildRemoteSessionCookie(token, { secure = false, maxAgeSeconds = 30 * 24 * 60 * 60 } = {}) {
  const maxAge = Math.max(0, Math.floor(Number(maxAgeSeconds) || 0));
  return `${REMOTE_SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}; Max-Age=${maxAge}`;
}

/** Coarse OS label for context only (never used for authorization). */
export function detectPlatformFromUserAgent(userAgent) {
  const ua = String(userAgent ?? '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'web';
}

/**
 * Durable, approval-gated pairing bootstrap over the shared store.
 *
 * Uses existing tables only:
 *   pairing_tokens  — host-issued, 15-minute, one-time code (consumed at claim)
 *   approvals       — pending → approved/rejected/expired decision gate
 *   audit_events    — request payload (hash-bound) + one-time exchange marker
 *   devices/device_policies/remote_sessions — created only on completion
 */
export class QrPairingService {
  constructor(db, { now = () => new Date(), requestTtlMs = QR_PAIRING_REQUEST_TTL_MS, sessionTtlMs } = {}) {
    if (!db) throw new Error('QrPairingService requires the shared store handle');
    if (typeof now !== 'function') throw new Error('now must be a function returning a Date');
    if (!Number.isInteger(requestTtlMs) || requestTtlMs < QR_PAIRING_MIN_REQUEST_TTL_MS || requestTtlMs > QR_PAIRING_MAX_REQUEST_TTL_MS) {
      throw new Error(`requestTtlMs must be an integer between ${QR_PAIRING_MIN_REQUEST_TTL_MS} and ${QR_PAIRING_MAX_REQUEST_TTL_MS}`);
    }
    if (sessionTtlMs !== undefined && (!Number.isInteger(sessionTtlMs) || sessionTtlMs < 60_000 || sessionTtlMs > 90 * 24 * 60 * 60 * 1000)) {
      throw new Error('sessionTtlMs must be an integer between 60s and 90 days');
    }
    this.db = db;
    this.requestTtlMs = requestTtlMs;
    this.sessionTtlMs = sessionTtlMs;
    this.clock = now;
  }

  #now() {
    const value = this.clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('clock returned an invalid date');
    return date;
  }

  #keys(pollToken) {
    if (typeof pollToken !== 'string' || !POLL_TOKEN_PATTERN.test(pollToken)) {
      throw new PairingError(401, 'INVALID_REQUEST', 'pairing request was not found');
    }
    const digest = sha256Hex(pollToken);
    const approvalSuffix = digest.slice(0, 24);
    const requestSuffix = digest.slice(24, 48);
    return {
      approvalId: `ap_qpr_${approvalSuffix}`,
      requestId: `pr_qpr_${requestSuffix}`,
      requestEventId: `ae_qpr_${approvalSuffix}`,
      exchangeEventId: `ae_qpx_${approvalSuffix}`,
    };
  }

  #loadPayloadForApprovalId(approvalId) {
    if (typeof approvalId !== 'string' || !approvalId.startsWith('ap_qpr_')) {
      throw new PairingError(401, 'INVALID_REQUEST', 'pairing request was not found');
    }
    const suffix = approvalId.slice('ap_qpr_'.length);
    const event = this.db.prepare('SELECT payload_json FROM audit_events WHERE id = ?').get(`ae_qpr_${suffix}`);
    if (!event) throw new PairingError(409, 'REQUEST_INTEGRITY', 'pairing request failed its integrity check');
    let payload;
    try { payload = JSON.parse(event.payload_json); } catch { payload = null; }
    if (!payload || payload.approvalId !== approvalId) {
      throw new PairingError(409, 'REQUEST_INTEGRITY', 'pairing request failed its integrity check');
    }
    return { payload, payloadJson: event.payload_json };
  }

  #assertApprovalIntegrity(row) {
    const { payload, payloadJson } = this.#loadPayloadForApprovalId(row.id);
    if (sha256Hex(payloadJson) !== row.payload_hash || payload.requestId !== row.scope_id) {
      throw new PairingError(409, 'REQUEST_INTEGRITY', 'pairing request failed its integrity check');
    }
    return payload;
  }

  #invalidate(row, nowIso) {
    this.db.prepare("UPDATE approvals SET status = 'invalidated', decided_at = ? WHERE id = ? AND status IN ('pending','approved')").run(nowIso, row.id);
    this.db.prepare('INSERT OR IGNORE INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
      `ae_qpi_${row.id.slice('ap_qpr_'.length)}`, 'remote.pairing.invalidated', JSON.stringify({ approvalId: row.id, requestId: row.scope_id, at: nowIso }),
    );
  }

  #requestExistsExchange(keys) {
    return Boolean(this.db.prepare('SELECT 1 AS ok FROM audit_events WHERE id = ?').get(keys.exchangeEventId));
  }

  #loadRequest({ requestId, pollToken }) {
    const keys = this.#keys(pollToken);
    if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId) || requestId !== keys.requestId) {
      throw new PairingError(401, 'INVALID_REQUEST', 'pairing request was not found');
    }
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(keys.approvalId);
    if (!row || row.kind !== QR_PAIRING_KIND || row.scope !== QR_PAIRING_SCOPE || row.scope_id !== requestId) {
      throw new PairingError(401, 'INVALID_REQUEST', 'pairing request was not found');
    }
    let payload;
    try {
      payload = this.#assertApprovalIntegrity(row);
    } catch (error) {
      if (error instanceof PairingError && error.code === 'REQUEST_INTEGRITY') this.#invalidate(row, this.#now().toISOString());
      throw error;
    }
    if (payload.approvalId !== row.id || payload.requestId !== requestId) {
      this.#invalidate(row, this.#now().toISOString());
      throw new PairingError(409, 'REQUEST_INTEGRITY', 'pairing request failed its integrity check');
    }
    return { keys, row, payload };
  }

  /**
   * Phone scans the QR and submits its device name. Atomically consumes the
   * host-issued pairing code and creates a pending approval request.
   * Never issues device credentials.
   */
  claim({ code, name, os = 'web', arch = 'web', agentVersion = 'web-remote/2.0' } = {}) {
    const normalizedCode = normalizePairingCode(code);
    const deviceName = sanitizeDeviceLabel(name, MAX_NAME_LENGTH);
    if (!deviceName) throw new PairingError(400, 'INVALID_NAME', 'device name is required');
    const deviceOs = sanitizeDeviceLabel(os, 32) || 'web';
    const deviceArch = sanitizeDeviceLabel(arch, 32) || 'web';
    const version = sanitizeDeviceLabel(agentVersion, 64) || 'web-remote/2.0';
    const requestedAtDate = this.#now();
    const requestedAt = requestedAtDate.toISOString();
    const codeHash = sha256Hex(normalizedCode);
    const db = this.db;

    db.exec('BEGIN IMMEDIATE');
    try {
      const token = db.prepare('SELECT * FROM pairing_tokens WHERE token_hash = ?').get(codeHash);
      if (!token || token.used_at || token.expires_at <= requestedAt) {
        throw new PairingError(401, 'INVALID_CODE', 'pairing code is invalid or expired');
      }
      if (!REMOTE_PERMISSION_PROFILES.includes(token.permission_profile)) {
        throw new PairingError(409, 'INVALID_PROFILE', 'pairing code carries an unsupported permission profile');
      }
      const expiresAtMs = Math.min(requestedAtDate.getTime() + this.requestTtlMs, Date.parse(token.expires_at));
      if (!(expiresAtMs > requestedAtDate.getTime())) throw new PairingError(401, 'INVALID_CODE', 'pairing code is invalid or expired');

      // One-time: consume the host-issued code at claim, inside the same
      // transaction. The legacy relay route and DeviceService.enroll both
      // reject `used_at` rows, so a claimed QR code cannot bypass approval.
      const consumed = db.prepare('UPDATE pairing_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').run(requestedAt, token.id);
      if (Number(consumed.changes) !== 1) throw new PairingError(401, 'INVALID_CODE', 'pairing code is invalid or expired');

      const pollToken = randomBytes(32).toString('base64url');
      const keys = this.#keys(pollToken);
      if (db.prepare('SELECT 1 AS ok FROM approvals WHERE id = ?').get(keys.approvalId)) {
        throw new Error('pairing request id collision');
      }
      const payload = {
        v: 1,
        requestId: keys.requestId,
        approvalId: keys.approvalId,
        pairingId: token.id,
        userId: token.user_id,
        permissionProfile: token.permission_profile,
        device: { name: deviceName, os: deviceOs, arch: deviceArch, agentVersion: version },
        requestedAt,
        expiresAt: new Date(expiresAtMs).toISOString(),
      };
      const payloadJson = JSON.stringify(payload);
      const payloadHash = sha256Hex(payloadJson);
      db.prepare(
        `INSERT INTO approvals (id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at)
         VALUES (?,?,?,?,?,'pending',?,?)`,
      ).run(keys.approvalId, QR_PAIRING_KIND, QR_PAIRING_SCOPE, keys.requestId, payloadHash, deviceName, payload.expiresAt);
      db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(keys.requestEventId, 'remote.pairing.requested', payloadJson);
      db.exec('COMMIT');
      return {
        requestId: keys.requestId,
        pollToken,
        status: 'pending',
        expiresAt: payload.expiresAt,
        permissionProfile: payload.permissionProfile,
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* ignore rollback noise */ }
      throw error;
    }
  }

  /** Read-only state for the polling phone. Never returns credentials. */
  status({ requestId, pollToken } = {}) {
    const { keys, row } = this.#loadRequest({ requestId, pollToken });
    const nowIso = this.#now().toISOString();
    const expired = row.expires_at <= nowIso;
    if (this.#requestExistsExchange(keys)) return { status: 'completed', expiresAt: row.expires_at };
    if (row.status === 'rejected') return { status: 'rejected', expiresAt: row.expires_at };
    if (row.status === 'invalidated') return { status: 'invalidated', expiresAt: row.expires_at };
    if (row.status === 'approved') return { status: expired ? 'expired' : 'approved', expiresAt: row.expires_at };
    if (row.status === 'expired' || expired) {
      if (row.status === 'pending' && expired) {
        this.db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ? AND status = 'pending'").run(row.id);
      }
      return { status: 'expired', expiresAt: row.expires_at };
    }
    return { status: 'pending', expiresAt: row.expires_at };
  }

  /**
   * Exchange an approved request for device credentials.
   * Returns { status } without secrets for pending/rejected/expired/completed;
   * returns { status:'paired', deviceId, sessionId, sessionToken, permissionProfile,
   * expiresAt, maxAgeSeconds } only after a valid owner approval.
   */
  complete({ requestId, pollToken } = {}) {
    const { keys, row, payload } = this.#loadRequest({ requestId, pollToken });
    const nowDate = this.#now();
    const nowIso = nowDate.toISOString();
    if (this.#requestExistsExchange(keys)) return { status: 'completed' };
    if (row.status === 'rejected') return { status: 'rejected' };
    if (row.status === 'invalidated') return { status: 'invalidated' };
    if (row.expires_at <= nowIso) {
      if (row.status === 'pending') this.db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ? AND status = 'pending'").run(row.id);
      return { status: 'expired' };
    }
    if (row.status === 'pending') return { status: 'pending' };
    if (row.status !== 'approved') return { status: row.status };
    if (row.decided_by !== payload.userId) {
      this.#invalidate(row, nowIso);
      throw new PairingError(409, 'INVALID_APPROVAL', 'pairing approval is not valid');
    }

    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const fresh = db.prepare('SELECT * FROM approvals WHERE id = ?').get(row.id);
      if (!fresh || fresh.status !== 'approved') {
        db.exec('ROLLBACK');
        return { status: fresh?.status ?? 'expired' };
      }
      if (fresh.expires_at <= nowIso) {
        db.exec('ROLLBACK');
        return { status: 'expired' };
      }
      if (db.prepare('SELECT 1 AS ok FROM audit_events WHERE id = ?').get(keys.exchangeEventId)) {
        db.exec('ROLLBACK');
        return { status: 'completed' };
      }
      // The host-issued token must still prove this exact claim: it was
      // consumed at the same instant the request was created, by the same
      // owner, with the same permission profile.
      const token = db.prepare('SELECT * FROM pairing_tokens WHERE id = ?').get(payload.pairingId);
      if (!token || !token.used_at || token.used_at !== payload.requestedAt || token.user_id !== payload.userId
          || token.permission_profile !== payload.permissionProfile) {
        db.exec('ROLLBACK');
        this.#invalidate(row, nowIso);
        throw new PairingError(409, 'REQUEST_INTEGRITY', 'pairing request failed its integrity check');
      }
      if (!REMOTE_PERMISSION_PROFILES.includes(payload.permissionProfile)) {
        db.exec('ROLLBACK');
        this.#invalidate(row, nowIso);
        throw new PairingError(409, 'REQUEST_INTEGRITY', 'pairing request failed its integrity check');
      }

      const deviceId = `d_${randomBytes(8).toString('hex')}`;
      db.prepare(
        `INSERT INTO devices (id, user_id, name, os, arch, agent_version, state, public_key, enrolled_at, last_heartbeat_at)
         VALUES (?,?,?,?,?,?,'online',NULL,?,?)`,
      ).run(deviceId, payload.userId, payload.device.name, payload.device.os, payload.device.arch, payload.device.agentVersion, nowIso, nowIso);
      db.prepare('INSERT INTO device_policies (device_id) VALUES (?)').run(deviceId);

      const session = createRemoteSession(db, {
        deviceId,
        permissionProfile: payload.permissionProfile,
        ...(this.sessionTtlMs === undefined ? {} : { ttlMs: this.sessionTtlMs }),
      });
      db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
        keys.exchangeEventId,
        'remote.pairing.exchanged',
        JSON.stringify({
          approvalId: row.id, requestId, pairingId: payload.pairingId, deviceId, sessionId: session.sessionId,
          permissionProfile: session.permissionProfile, at: nowIso,
        }),
      );
      db.exec('COMMIT');
      const maxAgeSeconds = Math.max(0, Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000));
      return {
        status: 'paired',
        deviceId,
        sessionId: session.sessionId,
        sessionToken: session.token,
        permissionProfile: session.permissionProfile,
        expiresAt: session.expiresAt,
        maxAgeSeconds,
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  /** Owner decision helper (same semantics as ApprovalService.decide for our rows). */
  decide({ approvalId, decision, decidedBy } = {}) {
    if (!['approved', 'rejected'].includes(decision)) throw new PairingError(400, 'INVALID_DECISION', "decision must be 'approved' or 'rejected'");
    const decider = sanitizeDeviceLabel(String(decidedBy ?? ''), 120);
    if (!decider) throw new PairingError(400, 'INVALID_DECIDER', 'decidedBy is required');
    if (typeof approvalId !== 'string' || !approvalId.startsWith('ap_qpr_')) {
      throw new PairingError(404, 'INVALID_REQUEST', 'pairing request was not found');
    }
    const nowIso = this.#now().toISOString();
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
    if (!row || row.kind !== QR_PAIRING_KIND || row.scope !== QR_PAIRING_SCOPE) {
      throw new PairingError(404, 'INVALID_REQUEST', 'pairing request was not found');
    }
    if (row.status !== 'pending') throw new PairingError(409, 'ALREADY_DECIDED', `pairing request is already ${row.status}`);
    if (row.expires_at <= nowIso) {
      this.db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ? AND status = 'pending'").run(row.id);
      throw new PairingError(410, 'EXPIRED', 'pairing request has expired');
    }
    let payload;
    try { payload = this.#assertApprovalIntegrity(row); } catch (error) {
      if (error instanceof PairingError) this.#invalidate(row, nowIso);
      throw error;
    }
    if (decider !== payload.userId) throw new PairingError(403, 'FORBIDDEN', 'only the pairing owner may decide this request');
    const updated = this.db.prepare(
      "UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
    ).run(decision, decider, nowIso, row.id);
    if (Number(updated.changes) !== 1) throw new PairingError(409, 'ALREADY_DECIDED', 'pairing request was decided by another request');
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
      `ae_qpd_${randomBytes(8).toString('hex')}`, `remote.pairing.${decision}`, JSON.stringify({ approvalId: row.id, requestId: row.scope_id, decidedBy: decider, at: nowIso }),
    );
    return { approvalId: row.id, requestId: row.scope_id, status: decision };
  }

  /** Pending requests for an owner-only UI; excludes secrets (poll tokens are never stored). */
  listPending() {
    const nowIso = this.#now().toISOString();
    this.db.prepare("UPDATE approvals SET status = 'expired' WHERE kind = ? AND scope = ? AND status = 'pending' AND expires_at <= ?")
      .run(QR_PAIRING_KIND, QR_PAIRING_SCOPE, nowIso);
    const rows = this.db.prepare(
      "SELECT * FROM approvals WHERE kind = ? AND scope = ? AND status = 'pending' AND expires_at > ? ORDER BY expires_at ASC",
    ).all(QR_PAIRING_KIND, QR_PAIRING_SCOPE, nowIso);
    const out = [];
    for (const row of rows) {
      let payload = null;
      let integrity = 'ok';
      try { payload = this.#assertApprovalIntegrity(row); } catch { integrity = 'failed'; }
      out.push({
        requestId: row.scope_id,
        approvalId: row.id,
        status: row.status,
        expiresAt: row.expires_at,
        requestedBy: row.requested_by ?? null,
        permissionProfile: payload?.permissionProfile ?? null,
        device: payload?.device ?? null,
        requestedAt: payload?.requestedAt ?? null,
        integrity,
      });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Hono routes for the *public* (unauthenticated) half of the bootstrap.
// Registration contract: call BEFORE the relay's auth middleware and add these
// paths to its skip lists (see docs/implementation/workstreams/v62-qr-pairing.md).
// ---------------------------------------------------------------------------
async function readJsonBody(c) {
  const declared = Number(c.req.header('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new PairingError(413, 'BODY_TOO_LARGE', 'request body is too large');
  let text;
  try { text = await c.req.text(); } catch { throw new PairingError(400, 'INVALID_BODY', 'request body could not be read'); }
  if (text.length > MAX_BODY_BYTES) throw new PairingError(413, 'BODY_TOO_LARGE', 'request body is too large');
  if (!text.trim()) return {};
  const type = c.req.header('content-type') ?? '';
  if (!/^application\/json\b/i.test(type)) throw new PairingError(415, 'UNSUPPORTED_TYPE', 'content-type must be application/json');
  let body;
  try { body = JSON.parse(text); } catch { throw new PairingError(400, 'INVALID_BODY', 'request body must be valid JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PairingError(400, 'INVALID_BODY', 'request body must be a JSON object');
  return body;
}

function sendPairingError(c, error) {
  c.header('cache-control', 'no-store');
  if (error instanceof PairingError) return c.json({ error: error.message, code: error.code }, error.status);
  return c.json({ error: 'pairing is unavailable' }, 500);
}

/**
 * Register the public QR pairing routes on a Hono app:
 *   POST /api/v1/remote/pair/claim
 *   POST /api/v1/remote/pair/status
 *   POST /api/v1/remote/pair/complete
 * Returns the QrPairingService instance so callers can also expose owner-only
 * list/decision routes or reuse it in tests.
 */
export function registerQrPairingRoutes(app, { db, now, requestTtlMs, sessionTtlMs, cookieSecure = false } = {}) {
  const service = new QrPairingService(db, { now, requestTtlMs, sessionTtlMs });
  const noStore = (c) => c.header('cache-control', 'no-store');

  app.post('/api/v1/remote/pair/claim', async (c) => {
    try {
      const body = await readJsonBody(c);
      const result = service.claim({
        code: body.code,
        name: body.name,
        os: detectPlatformFromUserAgent(c.req.header('user-agent')),
        arch: 'web',
        agentVersion: 'web-remote/2.0',
      });
      noStore(c);
      return c.json(result, 201);
    } catch (error) { return sendPairingError(c, error); }
  });

  app.post('/api/v1/remote/pair/status', async (c) => {
    try {
      const body = await readJsonBody(c);
      const result = service.status({ requestId: body.requestId, pollToken: body.pollToken });
      noStore(c);
      return c.json(result, 200);
    } catch (error) { return sendPairingError(c, error); }
  });

  app.post('/api/v1/remote/pair/complete', async (c) => {
    try {
      const body = await readJsonBody(c);
      const result = service.complete({ requestId: body.requestId, pollToken: body.pollToken });
      noStore(c);
      if (result.status === 'paired') {
        c.header('set-cookie', buildRemoteSessionCookie(result.sessionToken, { secure: cookieSecure, maxAgeSeconds: result.maxAgeSeconds }));
        return c.json({
          paired: true,
          deviceId: result.deviceId,
          permissionProfile: result.permissionProfile,
          expiresAt: result.expiresAt,
        }, 200);
      }
      if (result.status === 'pending') {
        c.header('retry-after', '2');
        return c.json({ status: 'pending', retryAfterSeconds: 2 }, 202);
      }
      if (result.status === 'rejected') return c.json({ error: 'pairing request was rejected' }, 403);
      if (result.status === 'expired') return c.json({ error: 'pairing request expired' }, 410);
      if (result.status === 'completed') return c.json({ error: 'pairing request was already completed' }, 409);
      if (result.status === 'invalidated') return c.json({ error: 'pairing request was invalidated' }, 409);
      return c.json({ error: 'pairing is unavailable' }, 500);
    } catch (error) { return sendPairingError(c, error); }
  });

  return service;
}

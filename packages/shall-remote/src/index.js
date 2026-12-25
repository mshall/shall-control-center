// shall-remote — private remote access enforcement (spec §18 Mode B, §33).
// Two guarantees, both enforced in code:
//  1. The relay never binds to a public address — only loopback, private LAN,
//     or the Tailscale CGNAT range (100.64.0.0/10). No public laptop ports (§33).
//  2. Every API call requires a fresh Ed25519 signature from an enrolled,
//     non-revoked device (the keypair created at enrollment; the platform only
//     ever stored the public key). Replay window: 5 minutes.

import { verify, sign, createHash, randomBytes, randomUUID } from 'node:crypto';

const PRIVATE_BINDS = [
  /^127\./, /^localhost$/, /^\[?::1\]?$/,
  /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // Tailscale CGNAT 100.64.0.0/10
];

export function assertPrivateBind(host) {
  if (!host || !PRIVATE_BINDS.some((re) => re.test(host))) {
    throw new Error(`remote relay refuses to bind to '${host}' — private networks only (spec §33: no public laptop ports)`);
  }
  return true;
}

export function isTailscaleAddress(host) {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host ?? '');
}

export const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

/**
 * Bounded in-process single-use guard for device signatures. The timestamp
 * window alone lets an identical signed request be replayed until it expires;
 * this consumes each signature once. Entries expire at timestamp + window and
 * the map is capped (oldest eviction) so a caller cannot grow it without bound.
 */
export function createDeviceReplayGuard({ windowMs = SIGNATURE_WINDOW_MS, maxEntries = 10000, now = () => Date.now() } = {}) {
  if (!Number.isInteger(windowMs) || windowMs <= 0) throw new Error('windowMs must be a positive integer');
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) throw new Error('maxEntries must be a positive integer');
  const seen = new Map();
  return {
    consume({ deviceId, signature, timestamp }) {
      if (!signature || !timestamp) return false;
      const parsedTimestamp = Date.parse(timestamp);
      if (!Number.isFinite(parsedTimestamp)) return false;
      const at = now(); const expiresAt = parsedTimestamp + windowMs + 1000; // 1s grace covers the inclusive verify boundary
      for (const [key, expiry] of seen) if (expiry <= at) seen.delete(key);
      // Key on the decoded signature bytes so alternate base64 spellings,
      // padding or whitespace of the same signature cannot dodge the guard.
      const key = createHash('sha256').update(`${deviceId ?? ''}\n`).update(Buffer.from(String(signature), 'base64')).digest('hex');
      if (seen.has(key)) return false;
      if (seen.size >= maxEntries) seen.delete(seen.keys().next().value);
      seen.set(key, expiresAt);
      return true;
    },
    size() { return seen.size; },
  };
}

/**
 * Verify a device signature over `${method}\n${path}\n${timestamp}\n${sha256(body)}`.
 * Pass `replayGuard` (from createDeviceReplayGuard) to also consume the signature once.
 * Returns { ok, deviceId?, reason? }.
 */
export function verifyDeviceRequest(db, { deviceId, signature, timestamp, method, path, body = '', replayGuard = null }) {
  if (!deviceId || !signature || !timestamp) return { ok: false, reason: 'missing device credentials' };
  const ts = Date.parse(timestamp);
  if (Number.isNaN(ts) || Math.abs(Date.now() - ts) > SIGNATURE_WINDOW_MS) {
    return { ok: false, reason: 'stale or invalid timestamp (replay window 5 min)' };
  }
  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) return { ok: false, reason: 'unknown device' };
  if (device.state === 'revoked') return { ok: false, reason: 'device revoked' };
  if (!device.public_key) return { ok: false, reason: 'device has no enrolled public key' };
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const payload = `${method}\n${path}\n${timestamp}\n${bodyHash}`;
  let ok = false;
  try {
    ok = verify(null, Buffer.from(payload), device.public_key, Buffer.from(signature, 'base64'));
  } catch {
    return { ok: false, reason: 'malformed signature' };
  }
  if (!ok) return { ok: false, reason: 'signature verification failed' };
  if (replayGuard && !replayGuard.consume({ deviceId, signature, timestamp })) return { ok: false, reason: 'replayed device request' };
  return { ok: true, deviceId };
}

/** Hono middleware enforcing device-signature auth on every request. */
export function deviceAuth(db, { replayGuard = null } = {}) {
  return async (c, next) => {
    const body = c.req.method === 'GET' || c.req.method === 'HEAD' ? '' : await c.req.text();
    const result = verifyDeviceRequest(db, {
      deviceId: c.req.header('x-device-id'),
      signature: c.req.header('x-device-signature'),
      timestamp: c.req.header('x-device-timestamp'),
      method: c.req.method,
      path: c.req.path,
      body,
      replayGuard,
    });
    if (!result.ok) return c.json({ error: `device auth failed: ${result.reason}` }, 401);
    c.set('deviceId', result.deviceId);
    // Re-inject the consumed body for downstream handlers.
    c.req.raw = new Request(c.req.raw.url, { method: c.req.method, headers: c.req.raw.headers, body: body || undefined });
    await next();
  };
}

/** Sign a request payload — used by the device agent and tests. */
export function signRequest(privateKeyPem, { method, path, body = '' }) {
  const timestamp = new Date().toISOString();
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const payload = `${method}\n${path}\n${timestamp}\n${bodyHash}`;
  return { timestamp, signature: sign(null, Buffer.from(payload), privateKeyPem).toString('base64') };
}

// ---------------------------------------------------------------------------
// Browser/PWA remote sessions + permission profiles (V3.0)
// ---------------------------------------------------------------------------
// Pairing remains a short-lived, single-use host authorization. After pairing
// the browser receives an opaque, device-bound session token in an HttpOnly
// cookie; only its SHA-256 hash is stored. Existing Ed25519 device signatures
// continue to work for the Node agent/automation clients.
export const REMOTE_SESSION_COOKIE = 'shall_remote_session';
export const REMOTE_PERMISSION_PROFILES = Object.freeze(['viewer', 'operator', 'reviewer', 'owner']);
const PROFILE_RANK = Object.freeze({ viewer: 0, operator: 1, reviewer: 2, owner: 3 });
const SESSION_DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
export function parseCookieHeader(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) { try { out[k] = decodeURIComponent(v); } catch { out[k] = v; } }
  }
  return out;
}

export function createRemoteSession(db, { deviceId, permissionProfile = 'operator', ttlMs = SESSION_DEFAULT_TTL_MS } = {}) {
  if (!deviceId) throw new Error('deviceId is required');
  if (!REMOTE_PERMISSION_PROFILES.includes(permissionProfile)) throw new Error('invalid remote permission profile');
  const device = db.prepare('SELECT id, state FROM devices WHERE id = ?').get(deviceId);
  if (!device) throw new Error('unknown device');
  if (device.state === 'revoked') throw new Error('device revoked');
  const ttl = Number(ttlMs);
  if (!Number.isFinite(ttl) || ttl < 60_000 || ttl > 90 * 24 * 60 * 60 * 1000) throw new Error('invalid session ttl');
  const token = randomBytes(32).toString('base64url');
  const id = `rs_${randomUUID().slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  db.prepare('INSERT INTO remote_sessions (id, device_id, token_hash, permission_profile, created_at, expires_at) VALUES (?,?,?,?,?,?)')
    .run(id, deviceId, tokenHash(token), permissionProfile, createdAt, expiresAt);
  return { sessionId: id, token, deviceId, permissionProfile, expiresAt };
}

export function verifyRemoteSession(db, token, { touch = true } = {}) {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'missing session cookie' };
  const row = db.prepare(`
    SELECT s.*, d.state AS device_state FROM remote_sessions s JOIN devices d ON d.id = s.device_id
    WHERE s.token_hash = ?`).get(tokenHash(token));
  if (!row) return { ok: false, reason: 'unknown session' };
  if (row.revoked_at) return { ok: false, reason: 'session revoked' };
  if (row.expires_at <= new Date().toISOString()) return { ok: false, reason: 'session expired' };
  if (row.device_state === 'revoked') return { ok: false, reason: 'device revoked' };
  if (touch) {
    try { db.prepare('UPDATE remote_sessions SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), row.id); } catch { /* best effort */ }
  }
  return { ok: true, sessionId: row.id, deviceId: row.device_id, permissionProfile: row.permission_profile };
}

export function revokeRemoteSession(db, sessionId) {
  return db.prepare('UPDATE remote_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(new Date().toISOString(), sessionId).changes > 0;
}
export function revokeAllRemoteSessionsForDevice(db, deviceId) {
  return db.prepare("UPDATE remote_sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL").run(new Date().toISOString(), deviceId).changes;
}

/**
 * Minimum permission required for a remote request. Unknown mutating paths are
 * owner-only (fail closed). Existing project/module policies still apply after
 * this transport-level profile gate.
 */
export function requiredRemotePermission(method, path) {
  const m = String(method || 'GET').toUpperCase();
  const p = String(path || '/').split('?')[0];
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return 'viewer';
  if (/^\/api\/v1\/action-items\/[^/]+\/(resolve|reject|defer)$/.test(p) || /^\/api\/v1\/actions\/[^/]+\/resolve$/.test(p)) return 'reviewer';
  if (/^\/api\/v1\/(prompts|backlogs|conversations|action-items|flow|execution|knowledge)(\/|$)/.test(p)) return 'operator';
  return 'owner';
}
export function authorizeRemoteRequest(permissionProfile, method, path) {
  const required = requiredRemotePermission(method, path);
  const have = PROFILE_RANK[permissionProfile] ?? -1;
  const need = PROFILE_RANK[required] ?? 99;
  return { ok: have >= need, required, profile: permissionProfile };
}

/**
 * Relay auth: accept a valid remote session cookie (browser/PWA) or fall back
 * to the original Ed25519 device signature path (Node agent/automation).
 * Cookie-authenticated mutations must originate from the same host (CSRF).
 */
export function remoteAuth(db) {
  const signatureAuth = deviceAuth(db);
  return async (c, next) => {
    const cookies = parseCookieHeader(c.req.header('cookie'));
    const token = cookies[REMOTE_SESSION_COOKIE];
    if (token) {
      const session = verifyRemoteSession(db, token);
      if (!session.ok) return c.json({ error: `remote session failed: ${session.reason}` }, 401);
      const method = c.req.method.toUpperCase();
      if (!['GET','HEAD','OPTIONS'].includes(method)) {
        const origin = c.req.header('origin');
        if (origin) {
          let valid = false;
          try { valid = new URL(origin).host === new URL(c.req.url).host; } catch { /* invalid origin */ }
          if (!valid) return c.json({ error: 'cross-origin remote command rejected' }, 403);
        }
      }
      c.set('deviceId', session.deviceId);
      c.set('permissionProfile', session.permissionProfile);
      c.set('authMethod', 'session');
      await next();
      return;
    }
    return signatureAuth(c, async () => {
      c.set('permissionProfile', 'owner'); // preserve prior full signed-device capability
      c.set('authMethod', 'signature');
      await next();
    });
  };
}
